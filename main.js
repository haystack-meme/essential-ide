const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, shell } = require('electron');
const fs = require('fs/promises');
const chokidar = require('chokidar');
const path = require('path');

// ---------- settings ----------
// Shared by all windows and kept in memory only (nothing is remembered between sessions).

const settings = {
  theme: 'Dark 2026',
  tabSize: 4,
  insertSpaces: false,
  fontFamily: process.platform === 'darwin' ? "Menlo, Monaco, 'Courier New', monospace"
    : process.platform === 'win32' ? "Consolas, 'Courier New', monospace"
    : "'Droid Sans Mono', 'monospace', monospace",
  fontSize: process.platform === 'darwin' ? 12 : 14,
  zoomLevel: 0,
  prettier: {}, // filled from Prettier's defaults at startup
};

// Prettier's formatting options (everything except special/CLI-only ones), for the Settings tab.
let prettierOptions = [];

async function loadPrettierOptions() {
  const prettier = await import('prettier');
  const info = await prettier.getSupportInfo();
  prettierOptions = info.options
    .filter((o) => o.category !== 'Special' && o.name !== 'parser' && o.name !== 'plugins')
    .map((o) => ({
      name: o.name,
      type: o.type,
      default: o.default,
      category: o.category,
      description: o.description,
      choices: o.choices && o.choices.map((c) => c.value),
    }));
  for (const o of prettierOptions) settings.prettier[o.name] = o.default;
  // Same indentation as the editor: tabs, 4 wide.
  settings.prettier.useTabs = true;
  settings.prettier.tabWidth = 4;
}

ipcMain.handle('get-settings', () => settings);
ipcMain.handle('prettier-options', () => prettierOptions);

// key is a setting name, or "prettier.<option>"; every window gets the new settings.
ipcMain.on('set-setting', (_e, key, value) => {
  if (key.startsWith('prettier.')) settings.prettier[key.slice(9)] = value;
  else settings[key] = value;
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('settings-changed', settings);
});

// ---------- windows ----------

const unsaved = new Map(); // webContents id -> has unsaved changes

function senderWindow(e) {
  return BrowserWindow.fromWebContents(e.sender);
}

// mode 'folder': tabs of workspaces (path = folder to open, optional); mode 'file': one file (path).
function createWindow(mode, filePath) {
  const win = new BrowserWindow({
    width: mode === 'file' ? 1000 : 1400,
    height: 900,
    backgroundColor: '#121314',
    // The app's top row is the title bar; the system draws the window buttons over it.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#191a1b', symbolColor: '#8c8c8c', height: 35 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const query = { mode };
  if (filePath) query.path = filePath;
  win.loadFile(path.join(__dirname, 'src', 'index.html'), { query });

  const id = win.webContents.id;
  win.on('close', (e) => {
    if (!unsaved.get(id)) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Close Without Saving', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'There are unsaved changes. Close anyway?',
    });
    if (choice !== 0) e.preventDefault();
  });
  win.on('closed', () => unsaved.delete(id));
  return win;
}

async function openFileDialog(parent) {
  const r = await dialog.showOpenDialog(parent, { properties: ['openFile'] });
  if (!r.canceled) createWindow('file', r.filePaths[0]);
}

ipcMain.on('open-file-window', (_e, file) => createWindow('file', file));
ipcMain.on('set-unsaved', (e, value) => unsaved.set(e.sender.id, value));

ipcMain.handle('pick-folder', async (_e) => {
  const r = await dialog.showOpenDialog(senderWindow(_e), { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('read-dir', async (_e, dir) => {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    let isDir = ent.isDirectory();
    if (ent.isSymbolicLink()) {
      try { isDir = (await fs.stat(full)).isDirectory(); } catch { isDir = false; }
    }
    out.push({ name: ent.name, path: full, isDir });
  }
  return out;
});

// A file's version on disk: changes whenever the file is modified.
async function diskVersion(file) {
  const st = await fs.stat(file);
  return `${st.mtimeMs}:${st.size}`;
}

ipcMain.handle('read-file', async (_e, file) => {
  const version = await diskVersion(file);
  const buf = await fs.readFile(file);
  if (buf.subarray(0, 8000).includes(0)) return { binary: true };
  return { binary: false, text: buf.toString('utf8'), version };
});

// Saves text. If expectedVersion is given and the file on disk has changed since then
// (another program edited it), nothing is written and { conflict: true } is returned.
ipcMain.handle('write-file', async (_e, file, text, expectedVersion) => {
  if (expectedVersion) {
    let current = null;
    try { current = await diskVersion(file); } catch { /* deleted: just write it again */ }
    if (current && current !== expectedVersion) return { conflict: true };
  }
  await fs.writeFile(file, text, 'utf8');
  return { version: await diskVersion(file) };
});

ipcMain.handle('confirm-save-conflict', (e, name) => ['overwrite', 'revert', 'cancel'][dialog.showMessageBoxSync(senderWindow(e), {
  type: 'warning',
  buttons: ['Overwrite', 'Revert', 'Cancel'],
  defaultId: 2,
  cancelId: 2,
  message: `Failed to save '${name}': The content of the file is newer.`,
  detail: 'The file was changed on disk after you opened it. Overwrite it with your changes, '
    + 'or revert to the version on disk (your changes are lost).',
})]);

// ---------- file watching ----------
// Each window watches its open files, their folders, and its explorers' visible folders
// (direct children only); changes are sent to the window as 'fs-event'.

const watchers = new Map(); // webContents id -> { watcher, paths }

ipcMain.on('set-watched', (e, paths) => {
  const id = e.sender.id;
  let w = watchers.get(id);
  if (!w) {
    const watcher = chokidar.watch([], {
      ignoreInitial: true,
      depth: 0,
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
    });
    for (const type of ['add', 'change', 'unlink', 'addDir', 'unlinkDir']) {
      watcher.on(type, (p) => { if (!e.sender.isDestroyed()) e.sender.send('fs-event', type, p); });
    }
    watcher.on('error', () => {}); // e.g. a watched folder became unreadable
    w = { watcher, paths: new Set() };
    watchers.set(id, w);
    e.sender.once('destroyed', () => { watcher.close(); watchers.delete(id); });
  }
  const next = new Set(paths);
  const added = [...next].filter((p) => !w.paths.has(p));
  const removed = [...w.paths].filter((p) => !next.has(p));
  if (added.length) w.watcher.add(added);
  if (removed.length) w.watcher.unwatch(removed);
  w.paths = next;
});

ipcMain.handle('icon-manifest', () => require('material-icon-theme/dist/material-icons.json'));

ipcMain.on('set-title-bar-colors', (e, color, symbolColor) => {
  if (process.platform !== 'darwin') senderWindow(e).setTitleBarOverlay({ color, symbolColor });
});

// The window buttons overlay is sized in screen pixels, so it follows the page zoom.
ipcMain.on('set-title-bar-height', (e, height) => {
  if (process.platform !== 'darwin') senderWindow(e).setTitleBarOverlay({ height });
});

// File menu: in the ☰ popup on Windows/Linux, in the system menu bar on macOS.
function fileMenu() {
  return {
    label: 'File',
    submenu: [
      { label: 'Open File...', click: (_item, win) => openFileDialog(win) },
      { type: 'separator' },
      process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' },
    ],
  };
}

// Windows/Linux: the title bar's ☰ button shows the menus as a popup.
const popupMenu = Menu.buildFromTemplate([fileMenu(), { role: 'editMenu' }]);
ipcMain.on('popup-menu', (e, x, y) => {
  popupMenu.popup({ window: senderWindow(e), x: Math.round(x), y: Math.round(y) });
});

ipcMain.handle('format', async (_e, text, filepath, options) => {
  const prettier = await import('prettier');
  const { inferredParser } = await prettier.getFileInfo(filepath);
  if (!inferredParser) throw new Error(`Prettier can't format ${path.basename(filepath)} (unsupported file type).`);
  return prettier.format(text, { ...options, filepath });
});

// ---------- explorer file operations ----------

async function exists(p) {
  try { await fs.lstat(p); return true; } catch { return false; }
}

ipcMain.handle('create-file', async (_e, file) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '', { flag: 'wx' }).catch((err) => {
    throw err.code === 'EEXIST' ? new Error(`A file or folder ${path.basename(file)} already exists at this location.`) : err;
  });
});

ipcMain.handle('create-folder', async (_e, dir) => {
  if (await exists(dir)) throw new Error(`A file or folder ${path.basename(dir)} already exists at this location.`);
  await fs.mkdir(dir, { recursive: true });
});

ipcMain.handle('rename-path', async (_e, from, to) => {
  // Allow changing only the letter case on case-insensitive file systems.
  if (from.toLowerCase() !== to.toLowerCase() && await exists(to)) {
    throw new Error(`A file or folder ${path.basename(to)} already exists at this location.`);
  }
  await fs.rename(from, to);
});

// "name.ext" -> "name copy.ext", "name copy 2.ext", ... (as VS Code names pasted copies)
async function freeCopyName(dir, name, isDir) {
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = path.join(dir, name);
  for (let i = 1; await exists(candidate); i++) {
    candidate = path.join(dir, `${base} copy${i > 1 ? ' ' + i : ''}${ext}`);
  }
  return candidate;
}

ipcMain.handle('copy-path', async (_e, src, destDir) => {
  const isDir = (await fs.stat(src)).isDirectory();
  if (isDir && (destDir + path.sep).startsWith(src + path.sep)) throw new Error('Cannot copy a folder into itself.');
  const dest = await freeCopyName(destDir, path.basename(src), isDir);
  await fs.cp(src, dest, { recursive: true, errorOnExist: true, force: false });
  return dest;
});

ipcMain.handle('move-path', async (_e, src, destDir) => {
  const dest = path.join(destDir, path.basename(src));
  if (dest === src) return dest;
  if ((destDir + path.sep).startsWith(src + path.sep)) throw new Error('Cannot move a folder into itself.');
  if (await exists(dest)) throw new Error(`A file or folder ${path.basename(dest)} already exists in the destination folder.`);
  try {
    await fs.rename(src, dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fs.cp(src, dest, { recursive: true, errorOnExist: true, force: false });
    await fs.rm(src, { recursive: true });
  }
  return dest;
});

ipcMain.handle('confirm-trash', (e, name, isDir) => dialog.showMessageBoxSync(senderWindow(e), {
  type: 'warning',
  buttons: ['Move to Trash', 'Cancel'],
  defaultId: 0,
  cancelId: 1,
  message: `Are you sure you want to delete '${name}'${isDir ? ' and its contents' : ''}?`,
  detail: `You can restore this ${isDir ? 'folder' : 'file'} from the Trash.`,
}) === 0);

ipcMain.handle('trash-path', (_e, p) => shell.trashItem(p));
ipcMain.on('show-item-in-folder', (_e, p) => shell.showItemInFolder(p));
ipcMain.on('write-clipboard', (_e, text) => clipboard.writeText(text));

// Native context menu; a click sends the chosen item's id back to the page.
ipcMain.on('context-menu', (e, items) => {
  const menu = Menu.buildFromTemplate(items.map((it) => (it.type === 'separator' ? { type: 'separator' } : {
    label: it.label,
    enabled: it.enabled,
    accelerator: it.accelerator,
    registerAccelerator: false,
    click: () => e.sender.send('context-menu-command', it.id),
  })));
  menu.popup({ window: senderWindow(e) });
});

// macOS needs its app menu (in the system menu bar) for Quit and the Edit shortcuts; other platforms use the ☰ popup.
Menu.setApplicationMenu(process.platform === 'darwin'
  ? Menu.buildFromTemplate([{ role: 'appMenu' }, fileMenu(), { role: 'editMenu' }])
  : null);

// Command line: `electron . [path]` (or `essential-ide [path]` when packaged). A folder opens in
// the workspace window, a file in a single-file window, nothing (or a missing path) an empty workspace window.
async function startupWindow() {
  const arg = process.argv[app.isPackaged ? 1 : 2];
  if (arg) {
    const target = path.resolve(arg);
    try {
      const stat = await fs.stat(target);
      return createWindow(stat.isDirectory() ? 'folder' : 'file', target);
    } catch { /* missing path: fall through */ }
  }
  return createWindow('folder');
}

app.whenReady().then(async () => {
  await loadPrettierOptions();
  await startupWindow();
});
app.on('window-all-closed', () => app.quit());
