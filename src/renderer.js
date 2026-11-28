/* global monaco, require, VSCODE_THEMES, isDarkTheme, toMonacoTheme, uiVariables */

// This window shows either tabs of workspaces ('folder') or a single file ('file').
const params = new URLSearchParams(location.search);
const MODE = params.get('mode') === 'file' ? 'file' : 'folder';
const START_PATH = params.get('path');

// Settings are shared by all windows and owned by the main process; these mirror them.
let settings;
const INDENT = {}; // { tabSize, insertSpaces }: preferred indentation
const FONT = {}; // { fontFamily, fontSize }: editor font
let currentTheme;
let iconManifest;
let prettierOptions = []; // [{ name, type, default, category, description, choices }]
const extToLanguage = {};

const mainTabsEl = document.getElementById('main-tabs');
const pagesEl = document.getElementById('pages');
const statusBarEl = document.getElementById('status-bar');
const toolbarEl = document.getElementById('toolbar');

// ---------- helpers ----------

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function basename(p) {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

// ---------- material icons ----------

const ICON_BASE = new URL('../node_modules/material-icon-theme/dist/', location.href);

function iconUrl(id) {
  return new URL(iconManifest.iconDefinitions[id].iconPath, ICON_BASE).href;
}

// Light themes use the manifest's "light" overrides first.
function lookup(section, key) {
  if (!isDarkTheme(currentTheme) && iconManifest.light[section] && iconManifest.light[section][key]) {
    return iconManifest.light[section][key];
  }
  return iconManifest[section][key];
}

function fileIcon(name) {
  const lower = name.toLowerCase();
  let id = lookup('fileNames', lower);
  if (!id) {
    // "a.test.ts" tries "test.ts" then "ts"
    const parts = lower.split('.');
    for (let i = 1; i < parts.length && !id; i++) id = lookup('fileExtensions', parts.slice(i).join('.'));
  }
  if (!id) {
    const dot = lower.lastIndexOf('.');
    const lang = extToLanguage[dot >= 0 ? lower.slice(dot) : ''] || extToLanguage[lower];
    if (lang) id = lookup('languageIds', lang);
  }
  return iconUrl(id || iconManifest.file);
}

function folderIcon(name, expanded) {
  const lower = name.toLowerCase();
  const id = lookup(expanded ? 'folderNamesExpanded' : 'folderNames', lower);
  return iconUrl(id || (expanded ? iconManifest.folderExpanded : iconManifest.folder));
}

// ---------- themes ----------

function applyTheme(theme) {
  currentTheme = theme;
  monaco.editor.setTheme(theme.monacoId);
  const vars = uiVariables(theme);
  for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
  document.documentElement.style.colorScheme = vars['--scheme'];
  window.api.setTitleBarColors(vars['--title-bg'], vars['--title-fg']);
  // Icons can differ between light and dark themes.
  for (const t of tabs) if (t.workspace) t.workspace.refreshIcons();
}

// ---------- main tabs ----------

// Each tab is a session ({ kind: 'session', folder, workspace }) or the settings tab ({ kind: 'settings' }).
const tabs = [];
let activeTab = null;
let nextSessionId = 1;

// ☰ button that pops up the File/Edit menus (Windows/Linux; macOS has its menu bar).
function addMenuButton() {
  if (window.api.platform === 'darwin') return;
  const menu = el('div', 'main-tab-button menu-button', '☰');
  menu.title = 'Menu';
  menu.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const r = menu.getBoundingClientRect();
    window.api.popupMenu(r.left, r.bottom);
  });
  mainTabsEl.appendChild(menu);
}

function renderMainTabs() {
  mainTabsEl.replaceChildren();
  addMenuButton();
  if (MODE === 'file') {
    // Single-file window: just the file's name in the title bar.
    const file = activeTab && activeTab.workspace.active;
    const name = file ? basename(file.path) : basename(START_PATH || '');
    const deleted = file && file.deleted ? ' (deleted)' : '';
    const title = el('div', 'file-title');
    if (file) {
      const icon = el('img', 'icon');
      icon.src = fileIcon(name);
      title.appendChild(icon);
    }
    title.appendChild(el('span', 'label' + (deleted ? ' deleted' : ''), name + deleted + (file && activeTab.workspace.isDirty(file) ? ' ●' : '')));
    title.title = file ? file.path : START_PATH || '';
    mainTabsEl.appendChild(title);
    mainTabsEl.appendChild(el('div', 'main-tab-spacer'));
    document.title = name;
    return;
  }
  const strip = el('div', 'tab-strip');
  mainTabsEl.appendChild(strip);
  for (const tab of tabs) {
    let label, title;
    if (tab.kind === 'settings') {
      label = title = 'Settings';
    } else {
      label = (tab.folder ? basename(tab.folder) : 'New Tab') + (tab.workspace && tab.workspace.hasDirty() ? ' ●' : '');
      title = tab.folder || 'New Tab';
    }
    const t = el('div', 'main-tab' + (tab === activeTab ? ' active' : ''));
    t.title = title;
    t.appendChild(el('span', 'label', label));
    t.addEventListener('mousedown', (e) => { if (e.button === 0) activate(tab); });
    const x = el('span', 'close', '×');
    x.addEventListener('mousedown', (e) => e.stopPropagation());
    x.addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab); });
    t.appendChild(x);
    strip.appendChild(t);
  }
  const plus = el('div', 'main-tab-button', '+');
  plus.title = 'New Tab';
  plus.addEventListener('click', () => activate(newSession()));
  strip.appendChild(plus);
  mainTabsEl.appendChild(el('div', 'main-tab-spacer'));
  const gear = el('div', 'main-tab-button', '⚙');
  gear.title = 'Settings';
  gear.addEventListener('click', openSettings);
  mainTabsEl.appendChild(gear);
}

function activate(tab) {
  activeTab = tab;
  for (const t of tabs) t.page.hidden = t !== tab;
  if (tab.workspace) tab.workspace.focus();
  renderMainTabs();
  updateStatusBar();
}

// ---------- toolbar ----------

function toolbarButton(label, onClick) {
  const b = el('button', 'tool-button', label);
  b.addEventListener('click', onClick);
  toolbarEl.appendChild(b);
  return b;
}

const toolbar = {
  explorer: toolbarButton('Explorer', () => activeTab.workspace.toggleExplorer()),
  open: toolbarButton('Open', async () => {
    const s = activeTab;
    if (s.workspace && s.workspace.hasDirty() &&
        !confirm(`"${basename(s.folder)}" has unsaved changes. Open another folder anyway?`)) return;
    const folder = await window.api.pickFolder();
    if (!folder || !tabs.includes(s)) return;
    openFolder(s, folder);
    updateUnsaved();
    activate(s);
  }),
  save: toolbarButton('Save', () => activeTab.workspace.save(activeTab.workspace.active)),
  saveAll: toolbarButton('Save All', () => activeTab.workspace.saveAll()),
  format: toolbarButton('Format', () => activeTab.workspace.format(activeTab.workspace.active)),
  fixIndent: toolbarButton('Fix Indentation', () => activeTab.workspace.fixIndentation()),
};

// The single-file window has no explorer, folders or other files.
if (MODE === 'file') for (const b of [toolbar.explorer, toolbar.open, toolbar.saveAll]) b.hidden = true;

function updateToolbar() {
  const ws = activeTab && activeTab.workspace;
  toolbar.explorer.disabled = !ws;
  toolbar.explorer.classList.toggle('on', !!(ws && ws.side && !ws.side.hidden));
  toolbar.open.disabled = !activeTab || activeTab.kind !== 'session';
  toolbar.save.disabled = !(ws && ws.active);
  toolbar.saveAll.disabled = !(ws && ws.hasDirty());
  toolbar.format.disabled = !(ws && ws.active);
  toolbar.fixIndent.disabled = !(ws && ws.active);
}

// Shows details of the active tab's open file: cursor, indentation, EOL, encoding, language.
function updateStatusBar() {
  updateToolbar();
  statusBarEl.replaceChildren();
  const ws = activeTab && activeTab.workspace;
  if (!ws || !ws.active || ws.editor.getModel() !== ws.active.model) return;
  const model = ws.active.model;
  const pos = ws.editor.getPosition();
  let selected = 0;
  for (const sel of ws.editor.getSelections()) selected += model.getValueLengthInRange(sel);
  const opts = model.getOptions();
  const langId = model.getLanguageId();
  const lang = monaco.languages.getLanguages().find((l) => l.id === langId);
  const items = [
    `Ln ${pos.lineNumber}, Col ${pos.column}` + (selected ? ` (${selected} selected)` : ''),
    opts.insertSpaces ? `Spaces: ${opts.indentSize}` : `Tab Size: ${opts.tabSize}`,
    'UTF-8',
    model.getEOL() === '\n' ? 'LF' : 'CRLF',
    (lang && lang.aliases && lang.aliases[0]) || langId,
  ];
  for (const text of items) statusBarEl.appendChild(el('span', 'status-item', text));
}

function addTab(tab) {
  tab.page.hidden = true;
  pagesEl.appendChild(tab.page);
  tabs.push(tab);
  return tab;
}

// Single-file window: one workspace with no explorer and no tabs, showing just this file.
function openSingleFile(path) {
  const s = addTab({ kind: 'session', id: nextSessionId++, folder: null, workspace: null, page: el('div', 'page') });
  s.workspace = new Workspace(s, null, true);
  s.page.appendChild(s.workspace.root);
  activate(s);
  if (path) s.workspace.openFile(path);
}

function newSession(folder) {
  const s = addTab({ kind: 'session', id: nextSessionId++, folder: null, workspace: null, page: el('div', 'page') });
  if (folder) openFolder(s, folder);
  else showPicker(s);
  return s;
}

function openSettings() {
  const existing = tabs.find((t) => t.kind === 'settings');
  activate(existing || addTab({ kind: 'settings', page: buildSettingsPage() }));
}

function showPicker(s) {
  const wrap = el('div', 'center');
  const btn = el('button', 'button', 'Open Folder…');
  btn.addEventListener('click', async () => {
    const folder = await window.api.pickFolder();
    if (folder) { openFolder(s, folder); activate(s); }
  });
  wrap.appendChild(el('div', 'heading', 'New Tab'));
  wrap.appendChild(btn);
  s.page.replaceChildren(wrap);
}

function openFolder(s, folder) {
  if (s.workspace) s.workspace.dispose();
  s.folder = folder;
  s.workspace = new Workspace(s, folder);
  s.page.replaceChildren(s.workspace.root);
  renderMainTabs();
  updateWatched();
}

function closeTab(tab) {
  if (tab.workspace && tab.workspace.hasDirty() &&
      !confirm(`"${basename(tab.folder)}" has unsaved changes. Close it anyway?`)) return;
  const i = tabs.indexOf(tab);
  if (tab.workspace) tab.workspace.dispose();
  tab.page.remove();
  tabs.splice(i, 1);
  updateUnsaved();
  updateWatched();
  if (tabs.length === 0) {
    activate(newSession());
  } else if (activeTab === tab) {
    activate(tabs[Math.min(i, tabs.length - 1)]);
  } else {
    renderMainTabs();
  }
}

// Tells the main process which paths this window watches: open files and their folders,
// and the folders shown in explorers.
function updateWatched() {
  const paths = new Set();
  for (const t of tabs) {
    const ws = t.workspace;
    if (!ws) continue;
    for (const f of ws.files) {
      paths.add(f.path);
      paths.add(dirname(f.path));
    }
    if (ws.explorer) for (const d of ws.explorer.watchedDirs()) paths.add(d);
  }
  window.api.setWatched([...paths]);
}

function updateUnsaved() {
  window.api.setUnsaved(tabs.some((t) => t.workspace && t.workspace.hasDirty()));
}

// Settings: a section list on the left, the selected section's settings on the right.
function buildSettingsPage() {
  const page = el('div', 'page settings');
  const nav = el('div', 'settings-nav');
  const content = el('div', 'settings-content');
  page.append(nav, content);

  const sections = [
    { title: 'General', build: buildGeneralSection },
    { title: 'Appearance', build: buildAppearanceSection },
    { title: 'Prettier', build: buildPrettierSection },
  ];
  const show = (section) => {
    for (const s of sections) s.navEl.classList.toggle('active', s === section);
    content.replaceChildren(el('div', 'heading', section.title), ...section.build());
    content.scrollTop = 0;
  };
  for (const section of sections) {
    section.navEl = el('div', 'settings-nav-item', section.title);
    section.navEl.addEventListener('click', () => show(section));
    nav.appendChild(section.navEl);
  }
  show(sections[0]);
  return page;
}

function buildGeneralSection() {
  const tabSize = el('div', 'setting');
  tabSize.appendChild(el('div', 'setting-title', 'Tab Size'));
  tabSize.appendChild(el('div', 'setting-desc', 'The number of spaces a tab is equal to. Used for new files and by Fix Indentation.'));
  const input = el('input', 'select');
  input.type = 'number';
  input.min = 1;
  input.value = INDENT.tabSize;
  input.addEventListener('change', () => {
    const n = parseInt(input.value, 10);
    if (Number.isInteger(n) && n >= 1) window.api.setSetting('tabSize', n); else input.value = INDENT.tabSize;
  });
  tabSize.appendChild(input);

  const useTabs = el('div', 'setting');
  useTabs.appendChild(el('div', 'setting-title', 'Use Tabs'));
  const label = el('label', 'setting-check');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = !INDENT.insertSpaces;
  box.addEventListener('change', () => window.api.setSetting('insertSpaces', !box.checked));
  label.append(box, el('span', 'setting-desc', 'Indent with tabs instead of spaces. Used for new files and by Fix Indentation.'));
  useTabs.appendChild(label);
  return [tabSize, useTabs];
}

// Applies settings from the main process (at startup and whenever any window changes one).
function applySettings(next) {
  const prev = settings;
  settings = next;
  Object.assign(INDENT, { tabSize: next.tabSize, insertSpaces: next.insertSpaces });
  Object.assign(FONT, { fontFamily: next.fontFamily, fontSize: next.fontSize });
  if (!prev || prev.theme !== next.theme) applyTheme(VSCODE_THEMES.find((t) => t.id === next.theme));
  if (prev && (prev.tabSize !== next.tabSize || prev.insertSpaces !== next.insertSpaces)) applyIndentDefaults();
  if (prev && (prev.fontFamily !== next.fontFamily || prev.fontSize !== next.fontSize)) applyFont();
  if (!prev || prev.zoomLevel !== next.zoomLevel) setZoom(next.zoomLevel);
}

// New files in every workspace use the preferred indentation (open files keep theirs).
function applyIndentDefaults() {
  for (const t of tabs) if (t.workspace) t.workspace.editor.updateOptions({ ...INDENT });
}

function buildAppearanceSection() {
  const row = el('div', 'setting');
  row.appendChild(el('div', 'setting-title', 'Color Theme'));
  row.appendChild(el('div', 'setting-desc', 'Specifies the color theme used in the workbench.'));
  const select = el('select', 'select');
  for (const t of VSCODE_THEMES) {
    const o = el('option', '', t.label);
    o.value = t.id;
    select.appendChild(o);
  }
  select.value = currentTheme.id;
  select.addEventListener('change', () => window.api.setSetting('theme', select.value));
  row.appendChild(select);

  const family = el('div', 'setting');
  family.appendChild(el('div', 'setting-title', 'Font Family'));
  family.appendChild(el('div', 'setting-desc', 'Controls the editor font family.'));
  const familyInput = el('input', 'select wide');
  familyInput.value = FONT.fontFamily;
  familyInput.addEventListener('change', () => {
    if (familyInput.value.trim()) window.api.setSetting('fontFamily', familyInput.value); else familyInput.value = FONT.fontFamily;
  });
  family.appendChild(familyInput);

  const size = el('div', 'setting');
  size.appendChild(el('div', 'setting-title', 'Font Size'));
  size.appendChild(el('div', 'setting-desc', 'Controls the editor font size in pixels.'));
  const sizeInput = el('input', 'select');
  sizeInput.type = 'number';
  sizeInput.min = 6;
  sizeInput.value = FONT.fontSize;
  sizeInput.addEventListener('change', () => {
    const n = parseInt(sizeInput.value, 10);
    if (Number.isInteger(n) && n >= 6) window.api.setSetting('fontSize', n); else sizeInput.value = FONT.fontSize;
  });
  size.appendChild(sizeInput);

  const zoom = el('div', 'setting');
  zoom.appendChild(el('div', 'setting-title', 'Default Zoom Level'));
  zoom.appendChild(el('div', 'setting-desc',
    'The window zoom level. 0 is 100%; each step above or below is 20% larger or smaller. Ctrl+= and Ctrl+- zoom in and out.'));
  const zoomInput = el('input', 'select');
  zoomInput.type = 'number';
  zoomInput.min = ZOOM_MIN;
  zoomInput.max = ZOOM_MAX;
  zoomInput.value = settings.zoomLevel;
  zoomInput.addEventListener('change', () => {
    const n = parseInt(zoomInput.value, 10);
    if (Number.isInteger(n) && n >= ZOOM_MIN && n <= ZOOM_MAX) window.api.setSetting('zoomLevel', n); else zoomInput.value = settings.zoomLevel;
  });
  zoom.appendChild(zoomInput);

  return [row, family, size, zoom];
}

function applyFont() {
  for (const t of tabs) if (t.workspace) t.workspace.editor.updateOptions({ ...FONT });
}

// ---------- zoom ----------

const ZOOM_MIN = -8;
const ZOOM_MAX = 8;
let zoomLevel = 0;

function setZoom(level) {
  zoomLevel = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, level));
  window.api.setZoomLevel(zoomLevel);
}

// Ctrl+= / Ctrl+- (Cmd on macOS) zoom the whole window in and out.
window.addEventListener('keydown', (e) => {
  const mod = window.api.platform === 'darwin' ? e.metaKey : e.ctrlKey;
  if (!mod || e.altKey) return;
  if (e.key === '=' || e.key === '+') setZoom(zoomLevel + 1);
  else if (e.key === '-' || e.key === '_') setZoom(zoomLevel - 1);
  else return;
  e.preventDefault();
  e.stopPropagation();
}, true);

// Prettier's options grouped by Prettier's own categories.
const PRETTIER_CATEGORY_TITLES = { Global: 'General', Common: 'Common', JavaScript: 'JavaScript', HTML: 'HTML' };

function buildPrettierSection() {
  const out = [];
  const categories = [...new Set([...Object.keys(PRETTIER_CATEGORY_TITLES), ...prettierOptions.map((o) => o.category)])];
  for (const cat of categories) {
    const opts = prettierOptions.filter((o) => o.category === cat);
    if (!opts.length) continue;
    out.push(el('div', 'setting-group', PRETTIER_CATEGORY_TITLES[cat] || cat));
    for (const opt of opts) out.push(prettierSettingRow(opt));
  }
  return out;
}

// "printWidth" -> "Print Width"
function titleFromName(name) {
  return name.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

function prettierSettingRow(opt) {
  const row = el('div', 'setting');
  row.appendChild(el('div', 'setting-title', titleFromName(opt.name)));
  const value = settings.prettier[opt.name];
  const set = (v) => window.api.setSetting('prettier.' + opt.name, v);
  if (opt.type === 'boolean') {
    const label = el('label', 'setting-check');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = value;
    box.addEventListener('change', () => set(box.checked));
    label.append(box, el('span', 'setting-desc', opt.description));
    row.appendChild(label);
  } else {
    row.appendChild(el('div', 'setting-desc', opt.description));
    if (opt.type === 'choice') {
      const select = el('select', 'select');
      for (const c of opt.choices) {
        const o = el('option', '', c);
        o.value = c;
        select.appendChild(o);
      }
      select.value = value;
      select.addEventListener('change', () => set(select.value));
      row.appendChild(select);
    } else {
      const input = el('input', 'select');
      input.type = 'number';
      input.min = 0;
      input.value = value;
      input.addEventListener('change', () => {
        const n = parseInt(input.value, 10);
        if (Number.isInteger(n) && n >= 0) set(n);
        else input.value = settings.prettier[opt.name];
      });
      row.appendChild(input);
    }
  }
  return row;
}

// ---------- workspace: explorer + tabbed editor ----------

class Workspace {
  // single: a single-file window's workspace (no explorer, no editor tabs).
  constructor(session, folder, single = false) {
    this.session = session;
    this.folder = folder;
    this.files = []; // { path, model, viewState, savedVersion, tabEl }
    this.active = null;

    this.root = el('div', 'workspace');
    this.explorer = single ? null : new Explorer(this, folder);
    this.side = single ? null : this.explorer.el;

    const main = el('div', 'editor-area');
    this.tabsEl = el('div', 'editor-tabs');
    this.editorEl = el('div', 'editor');
    this.emptyEl = el('div', 'editor-empty');
    main.append(this.tabsEl, this.editorEl, this.emptyEl);
    if (single) {
      this.tabsEl.hidden = true;
      this.root.append(main);
    } else {
      this.sash = el('div', 'sash');
      this.sash.addEventListener('pointerdown', (e) => this.startResize(e));
      this.root.append(this.side, this.sash, main);
    }

    this.editor = monaco.editor.create(this.editorEl, {
      automaticLayout: true, model: null, minimap: { enabled: false }, ...INDENT, ...FONT,
    });
    this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.save(this.active));
    this.editor.onDidChangeCursorSelection(() => updateStatusBar());
    this.updateEditorVisibility();
  }

  // Drag the sash to resize the explorer.
  startResize(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = this.side.getBoundingClientRect().width;
    this.sash.setPointerCapture(e.pointerId);
    this.sash.classList.add('active');
    const move = (ev) => {
      const max = this.root.getBoundingClientRect().width - 200;
      this.side.style.width = Math.max(120, Math.min(max, startWidth + ev.clientX - startX)) + 'px';
    };
    const end = () => {
      this.sash.classList.remove('active');
      this.sash.removeEventListener('pointermove', move);
      this.sash.removeEventListener('pointerup', end);
      this.sash.removeEventListener('lostpointercapture', end);
    };
    this.sash.addEventListener('pointermove', move);
    this.sash.addEventListener('pointerup', end);
    this.sash.addEventListener('lostpointercapture', end);
  }

  toggleExplorer() {
    if (!this.side) return;
    this.side.hidden = !this.side.hidden;
    this.sash.hidden = this.side.hidden;
    updateToolbar();
  }

  refreshIcons() {
    if (this.explorer) this.explorer.refreshIcons();
    renderMainTabs();
    for (const f of this.files) f.iconEl.src = fileIcon(basename(f.path));
  }

  // A file or folder was renamed/moved: open files under it follow it.
  pathMoved(oldPath, newPath) {
    for (const f of this.files) {
      if (!isInside(f.path, oldPath)) continue;
      f.path = newPath + f.path.slice(oldPath.length);
      const name = basename(f.path);
      f.tabEl.title = f.path;
      f.tabEl.querySelector('.label').textContent = name;
      f.iconEl.src = fileIcon(name);
      const dot = name.lastIndexOf('.');
      const lang = extToLanguage[name.toLowerCase()] || (dot >= 0 && extToLanguage[name.slice(dot).toLowerCase()]) || 'plaintext';
      if (f.model.getLanguageId() !== lang) monaco.editor.setModelLanguage(f.model, lang);
      this.diskChanged(f); // picks up the new path's disk version
    }
    updateWatched();
    renderMainTabs();
    updateStatusBar();
  }

  async openFile(path) {
    let file = this.files.find((f) => f.path === path);
    if (!file) {
      let result;
      try {
        result = await window.api.readFile(path);
      } catch (err) {
        alert(`Could not open ${path}: ${err.message || err}`);
        return;
      }
      file = this.files.find((f) => f.path === path); // opened meanwhile
      if (!file) {
        if (result.binary) {
          alert(`${basename(path)} is a binary file and can't be opened.`);
          return;
        }
        const uri = monaco.Uri.from({ scheme: 'file', authority: 'session' + this.session.id, path: '/' + path.replace(/^\/+/, '') });
        const model = monaco.editor.createModel(result.text, undefined, uri);
        // savedVersion: the model version matching the disk; diskVersion: the file's version on disk.
        file = { path, model, viewState: null, savedVersion: model.getAlternativeVersionId(), diskVersion: result.version, deleted: false };
        file.tabEl = this.makeFileTab(file);
        model.onDidChangeContent(() => this.updateDirty(file));
        model.onDidChangeOptions(() => updateStatusBar());
        model.onDidChangeLanguage(() => updateStatusBar());
        this.files.push(file);
        updateWatched();
      }
    }
    this.show(file);
  }

  makeFileTab(file) {
    const tab = el('div', 'editor-tab');
    tab.title = file.path;
    file.iconEl = el('img', 'icon');
    file.iconEl.src = fileIcon(basename(file.path));
    const close = el('span', 'close');
    close.addEventListener('mousedown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => { e.stopPropagation(); this.closeFile(file); });
    tab.append(file.iconEl, el('span', 'label', basename(file.path)), close);
    tab.addEventListener('mousedown', (e) => { if (e.button === 0) this.show(file); });
    this.tabsEl.appendChild(tab);
    return tab;
  }

  show(file) {
    if (this.active === file) { this.editor.focus(); return; }
    if (this.active) this.active.viewState = this.editor.saveViewState();
    this.active = file;
    for (const f of this.files) f.tabEl.classList.toggle('active', f === file);
    this.editor.setModel(file ? file.model : null);
    if (file) {
      if (file.viewState) this.editor.restoreViewState(file.viewState);
      file.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      this.editor.focus();
    }
    this.updateEditorVisibility();
    if (MODE === 'file') renderMainTabs();
    updateStatusBar();
  }

  isDirty(file) {
    return file.model.getAlternativeVersionId() !== file.savedVersion;
  }

  hasDirty() {
    return this.files.some((f) => this.isDirty(f));
  }

  updateDirty(file) {
    const dirty = this.isDirty(file);
    if (file.tabEl.classList.contains('dirty') !== dirty) {
      file.tabEl.classList.toggle('dirty', dirty);
      renderMainTabs();
      updateUnsaved();
      updateToolbar();
    }
  }

  async format(file) {
    if (!file) return;
    const model = file.model;
    const version = model.getAlternativeVersionId();
    let formatted;
    try {
      formatted = await window.api.format(model.getValue(), file.path, settings.prettier);
    } catch (err) {
      alert(String(err.message || err).replace(/^Error invoking remote method 'format': (Error: )?/, ''));
      return;
    }
    // Skip if the file was edited or closed while Prettier was running, or nothing changed.
    if (model.isDisposed() || model.getAlternativeVersionId() !== version || formatted === model.getValue()) return;
    const view = this.active === file ? this.editor.saveViewState() : null;
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: formatted }], () => null);
    model.pushStackElement();
    if (view) this.editor.restoreViewState(view);
  }

  // Converts the active file's indentation to the preferred style (undoable).
  async fixIndentation() {
    if (!this.active) return;
    // Turn indentation into tabs using the file's current (detected) indent size, switch to the
    // preferred size, then expand the tabs into spaces if spaces are preferred.
    await this.editor.getAction('editor.action.indentationToTabs').run();
    this.active.model.updateOptions({ ...INDENT, indentSize: INDENT.tabSize });
    if (INDENT.insertSpaces) await this.editor.getAction('editor.action.indentationToSpaces').run();
    updateStatusBar();
    this.editor.focus();
  }

  async saveAll() {
    for (const f of this.files.filter((f) => this.isDirty(f))) await this.save(f);
  }

  // force: overwrite even if the file changed on disk since it was opened or last saved.
  async save(file, force = false) {
    if (!file) return;
    const version = file.model.getAlternativeVersionId();
    let result;
    try {
      result = await window.api.writeFile(file.path, file.model.getValue(), force ? null : file.diskVersion);
    } catch (err) {
      alert(`Could not save ${file.path}: ${err.message || err}`);
      return;
    }
    if (result.conflict) {
      const choice = await window.api.confirmSaveConflict(basename(file.path));
      if (choice === 'overwrite') await this.save(file, true);
      else if (choice === 'revert') await this.revert(file);
      return;
    }
    file.savedVersion = version;
    file.diskVersion = result.version;
    this.setDeleted(file, false);
    this.updateDirty(file);
  }

  // Replaces the file's text with the version on disk (undoable), discarding unsaved changes.
  async revert(file) {
    let result;
    try {
      result = await window.api.readFile(file.path);
    } catch (err) {
      alert(`Could not read ${file.path}: ${err.message || err}`);
      return;
    }
    if (result.binary || file.model.isDisposed()) return;
    this.replaceText(file, result.text);
    file.savedVersion = file.model.getAlternativeVersionId();
    file.diskVersion = result.version;
    this.setDeleted(file, false);
    this.updateDirty(file);
  }

  replaceText(file, text) {
    const model = file.model;
    if (model.getValue() === text) return;
    const view = this.active === file ? this.editor.saveViewState() : null;
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    model.pushStackElement();
    if (view) this.editor.restoreViewState(view);
  }

  // The file changed (or reappeared) on disk. Files without unsaved changes reload, as in
  // VS Code; files with unsaved changes keep them, and saving will ask before overwriting.
  async diskChanged(file) {
    let result;
    try {
      result = await window.api.readFile(file.path);
    } catch {
      return; // gone again; the unlink event marks it deleted
    }
    if (result.binary || file.model.isDisposed() || !this.files.includes(file)) return;
    this.setDeleted(file, false);
    if (file.model.getValue() === result.text) {
      file.diskVersion = result.version;
      file.savedVersion = file.model.getAlternativeVersionId();
      this.updateDirty(file);
    } else if (!this.isDirty(file)) {
      this.replaceText(file, result.text);
      file.diskVersion = result.version;
      file.savedVersion = file.model.getAlternativeVersionId();
      this.updateDirty(file);
    }
  }

  // Deleted files stay open, marked "(deleted)"; saving creates them again.
  setDeleted(file, deleted) {
    if (file.deleted === deleted) return;
    file.deleted = deleted;
    file.tabEl.classList.toggle('deleted', deleted);
    file.tabEl.title = file.path + (deleted ? ' (deleted)' : '');
    renderMainTabs();
  }

  // Handles a watcher event for a path in this window.
  onFsEvent(type, path) {
    for (const f of this.files) {
      if (f.path === path && (type === 'change' || type === 'add')) this.diskChanged(f);
      else if (f.path === path && type === 'unlink') this.setDeleted(f, true);
      else if (type === 'unlinkDir' && isInside(f.path, path)) this.setDeleted(f, true);
    }
    if (this.explorer && type !== 'change') this.explorer.fsEvent(path);
  }

  closeFile(file) {
    if (this.isDirty(file) && !confirm(`Close ${basename(file.path)} without saving?`)) return;
    const i = this.files.indexOf(file);
    this.files.splice(i, 1);
    file.tabEl.remove();
    if (this.active === file) {
      this.active = null;
      this.show(this.files[Math.min(i, this.files.length - 1)] || null);
    }
    file.model.dispose();
    renderMainTabs();
    updateUnsaved();
    updateWatched();
  }

  updateEditorVisibility() {
    this.editorEl.hidden = !this.active;
    this.emptyEl.hidden = !!this.active;
  }

  focus() {
    if (this.active) this.editor.focus();
  }

  dispose() {
    this.editor.dispose();
    for (const f of this.files) f.model.dispose();
  }
}

// ---------- startup ----------

require.config({ paths: { vs: '../node_modules/monaco-editor/min/vs' } });
require(['vs/editor/editor.main'], async () => {
  iconManifest = await window.api.iconManifest();
  prettierOptions = await window.api.prettierOptions();
  for (const lang of monaco.languages.getLanguages()) {
    for (const ext of lang.extensions || []) extToLanguage[ext.toLowerCase()] ??= lang.id;
    for (const name of lang.filenames || []) extToLanguage[name.toLowerCase()] ??= lang.id;
  }
  VSCODE_THEMES.forEach((t, i) => {
    t.monacoId = 'vscode-theme-' + i; // Monaco theme names must be alphanumeric
    monaco.editor.defineTheme(t.monacoId, toMonacoTheme(t));
  });
  applySettings(await window.api.getSettings());
  window.api.onSettingsChanged(applySettings);
  window.api.onFsEvent((type, p) => { for (const t of tabs) if (t.workspace) t.workspace.onFsEvent(type, p); });
  if (MODE === 'file') openSingleFile(START_PATH);
  else activate(newSession(START_PATH || undefined));
});
