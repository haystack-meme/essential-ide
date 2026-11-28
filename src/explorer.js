/* global el, basename, fileIcon, folderIcon */

// The file explorer of a workspace, modeled on VS Code's: a collapsible folder section with
// New File / New Folder / Refresh / Collapse actions, a right-click menu, inline create and
// rename, cut/copy/paste of files, and delete to trash.

const SEP = window.api.platform === 'win32' ? '\\' : '/';
const MOD = window.api.platform === 'darwin' ? 'Cmd' : 'Ctrl';

function joinPath(dir, name) {
  return dir.endsWith(SEP) ? dir + name : dir + SEP + name;
}

function dirname(p) {
  const i = p.lastIndexOf(SEP);
  return i <= 0 ? p.slice(0, i + 1) : p.slice(0, i);
}

function isInside(p, dir) {
  return p === dir || p.startsWith(dir.endsWith(SEP) ? dir : dir + SEP);
}

function errorText(err) {
  return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// Cut/copied files are shared by all workspaces in the window, as in VS Code.
let fileClipboard = null; // { paths: [...], cut: boolean }

class Explorer {
  constructor(workspace, folder) {
    this.ws = workspace;
    this.folder = folder;
    this.expanded = new Set(); // paths of expanded folders
    this.selectedPath = null;
    this.rows = new Map(); // path -> row element
    this.refreshGeneration = 0;

    this.el = el('div', 'explorer');
    this.el.appendChild(el('div', 'explorer-title', 'EXPLORER'));

    this.header = el('div', 'explorer-folder');
    this.headerTwistie = el('span', 'twistie arrow');
    const name = el('span', 'explorer-folder-name', basename(folder).toUpperCase());
    const actions = el('div', 'explorer-actions');
    const action = (icon, title, fn) => {
      const a = el('span', 'explorer-action codicon codicon-' + icon);
      a.title = title;
      a.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      actions.appendChild(a);
    };
    action('new-file', 'New File...', () => this.startCreate(this.targetFolder(), false));
    action('new-folder', 'New Folder...', () => this.startCreate(this.targetFolder(), true));
    action('refresh', 'Refresh Explorer', () => this.refresh());
    action('collapse-all', 'Collapse Folders in Explorer', () => this.collapseAll());
    this.header.append(this.headerTwistie, name, actions);
    this.header.title = folder;
    this.header.addEventListener('click', () => {
      this.tree.hidden = !this.tree.hidden;
      this.headerTwistie.classList.toggle('collapsed', this.tree.hidden);
    });
    this.el.appendChild(this.header);

    this.tree = el('div', 'tree');
    this.tree.tabIndex = 0;
    this.tree.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.tree-row')) return;
      e.preventDefault();
      this.select(null);
      this.showMenu(null);
    });
    this.tree.addEventListener('keydown', (e) => this.onKey(e));
    this.tree.addEventListener('mousedown', (e) => {
      if (e.button === 0 && !e.target.closest('.tree-row')) this.select(null);
    });
    this.el.appendChild(this.tree);

    this.refresh();
  }

  // ---------- rendering ----------

  // Rebuilds the whole tree from disk, keeping expanded folders and the selection.
  async refresh() {
    const gen = ++this.refreshGeneration;
    const rows = new Map();
    const content = await this.buildChildren(this.folder, 0, rows);
    if (gen !== this.refreshGeneration) return; // a newer refresh started meanwhile
    this.rows = rows;
    this.tree.replaceChildren(...content);
    const sel = this.rows.get(this.selectedPath);
    if (sel) sel.classList.add('selected');
    else this.selectedPath = null;
  }

  async buildChildren(dir, depth, rows) {
    let entries;
    try {
      entries = await window.api.readDir(dir);
    } catch (err) {
      return [el('div', 'tree-error', errorText(err))];
    }
    entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1)
      : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })));
    const nodes = [];
    for (const entry of entries) {
      const node = this.makeNode(entry, depth, rows);
      if (entry.isDir && this.expanded.has(entry.path)) {
        node.children.replaceChildren(...await this.buildChildren(entry.path, depth + 1, rows));
      }
      nodes.push(node.el);
    }
    return nodes;
  }

  makeNode(entry, depth, rows) {
    const nodeEl = el('div', 'tree-node');
    const row = el('div', 'tree-row');
    row.style.paddingLeft = 8 + depth * 8 + 'px';
    row.title = entry.path;
    row.entry = entry;
    row.depth = depth;
    const twistie = el('span', 'twistie' + (entry.isDir ? ' arrow' : ''));
    const icon = el('img', 'icon');
    row.labelEl = el('span', 'tree-label', entry.name);
    row.append(twistie, icon, row.labelEl);
    if (fileClipboard && fileClipboard.cut && fileClipboard.paths.includes(entry.path)) row.classList.add('cut');
    nodeEl.appendChild(row);
    rows.set(entry.path, row);

    let children = null;
    if (entry.isDir) {
      const open = this.expanded.has(entry.path);
      children = el('div', 'tree-children');
      children.hidden = !open;
      twistie.classList.toggle('collapsed', !open);
      nodeEl.appendChild(children);
      row.childrenEl = children;
      row.setIcon = () => { icon.src = folderIcon(entry.name, this.expanded.has(entry.path)); };
      row.addEventListener('click', () => {
        this.select(entry.path);
        this.setExpanded(row, !this.expanded.has(entry.path));
      });
    } else {
      row.setIcon = () => { icon.src = fileIcon(entry.name); };
      row.addEventListener('click', () => { this.select(entry.path); this.ws.openFile(entry.path); });
    }
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.select(entry.path);
      this.tree.focus();
      this.showMenu(entry);
    });
    row.setIcon();
    return { el: nodeEl, children };
  }

  async setExpanded(row, open) {
    const path = row.entry.path;
    if (open) this.expanded.add(path);
    else this.expanded.delete(path);
    updateWatched();
    row.querySelector('.twistie').classList.toggle('collapsed', !open);
    row.childrenEl.hidden = !open;
    row.setIcon();
    if (open) {
      const rows = new Map();
      const content = await this.buildChildren(path, row.depth + 1, rows);
      if (!this.expanded.has(path) || this.rows.get(path) !== row) return; // collapsed or refreshed meanwhile
      for (const [p, r] of rows) this.rows.set(p, r);
      row.childrenEl.replaceChildren(...content);
    }
  }

  collapseAll() {
    this.expanded.clear();
    this.refresh();
    updateWatched();
  }

  // Folders whose contents are visible: the root and expanded folders.
  watchedDirs() {
    return [this.folder, ...this.expanded];
  }

  // Something was added/removed on disk: refresh if it's in a visible folder (batched).
  fsEvent(path) {
    const dir = dirname(path);
    if (dir !== this.folder && !this.expanded.has(dir)) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), 100);
  }

  select(path) {
    const old = this.rows.get(this.selectedPath);
    if (old) old.classList.remove('selected');
    this.selectedPath = path;
    const row = this.rows.get(path);
    if (row) row.classList.add('selected');
  }

  refreshIcons() {
    for (const row of this.rows.values()) row.setIcon();
  }

  // Folder that New File/New Folder/Paste act on: the selected folder, the selected file's folder, or the root.
  targetFolder(entry = this.selectedEntry()) {
    if (!entry) return this.folder;
    return entry.isDir ? entry.path : dirname(entry.path);
  }

  selectedEntry() {
    const row = this.rows.get(this.selectedPath);
    return row ? row.entry : null;
  }

  // ---------- context menu ----------

  showMenu(entry) {
    const items = [];
    const add = (id, label, accelerator, enabled = true) => items.push({ id, label, accelerator, enabled });
    const sep = () => items.push({ type: 'separator' });
    if (entry && !entry.isDir) {
      add('openWindow', 'Open in New Window');
      sep();
    }
    if (!entry || entry.isDir) {
      add('newFile', 'New File...');
      add('newFolder', 'New Folder...');
    }
    add('reveal', window.api.platform === 'darwin' ? 'Reveal in Finder'
      : window.api.platform === 'win32' ? 'Reveal in File Explorer' : 'Open Containing Folder', 'Ctrl+Alt+R');
    sep();
    if (entry) {
      add('cut', 'Cut', `${MOD}+X`);
      add('copy', 'Copy', `${MOD}+C`);
    }
    add('paste', 'Paste', `${MOD}+V`, !!fileClipboard);
    sep();
    add('copyPath', 'Copy Path', 'Ctrl+Alt+C');
    add('copyRelativePath', 'Copy Relative Path', 'Ctrl+Shift+Alt+C');
    if (entry) {
      sep();
      add('rename', 'Rename...', 'F2');
      add('delete', 'Delete', 'Delete');
    }
    window.api.contextMenu(items, (id) => this.run(id, entry));
  }

  run(id, entry) {
    const path = entry ? entry.path : this.folder;
    switch (id) {
      case 'newFile': return this.startCreate(this.targetFolder(entry), false);
      case 'newFolder': return this.startCreate(this.targetFolder(entry), true);
      case 'openWindow': return window.api.openFileWindow(path);
      case 'reveal': return window.api.showItemInFolder(path);
      case 'cut': return this.setClipboard(entry, true);
      case 'copy': return this.setClipboard(entry, false);
      case 'paste': return this.paste(this.targetFolder(entry));
      case 'copyPath': return window.api.writeClipboard(path);
      case 'copyRelativePath': return window.api.writeClipboard(path === this.folder ? '' : path.slice(this.folder.length + 1));
      case 'rename': return this.startRename(entry);
      case 'delete': return this.delete(entry);
    }
  }

  onKey(e) {
    if (e.target !== this.tree) return; // typing in an inline input
    const entry = this.selectedEntry();
    const mod = window.api.platform === 'darwin' ? e.metaKey : e.ctrlKey;
    let id = null;
    if (e.key === 'F2' && entry) id = 'rename';
    else if (e.key === 'Delete' && entry) id = 'delete';
    else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'x' && entry) id = 'cut';
    else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && entry) id = 'copy';
    else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v' && fileClipboard) id = 'paste';
    else if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c') id = 'copyPath';
    else if (e.ctrlKey && e.altKey && e.shiftKey && e.key.toLowerCase() === 'c') id = 'copyRelativePath';
    else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'r') id = 'reveal';
    if (!id) return;
    e.preventDefault();
    this.run(id, entry);
  }

  // ---------- inline input (new file/folder, rename) ----------

  // Shows an input box in the tree; calls commit(value) on Enter or blur, nothing on Escape.
  // onEnd (optional) runs first whenever the input goes away.
  inlineInput(container, before, depth, isDir, name, initialValue, selectEnd, commit, onEnd) {
    const row = el('div', 'tree-row editing');
    row.style.paddingLeft = 8 + depth * 8 + 'px';
    const icon = el('img', 'icon');
    const input = el('input', 'tree-input');
    input.value = initialValue;
    const setIcon = () => { icon.src = isDir ? folderIcon(input.value || name, false) : fileIcon(input.value || name); };
    setIcon();
    row.append(el('span', 'twistie' + (isDir ? ' arrow collapsed' : '')), icon, input);
    container.insertBefore(row, before);
    input.focus();
    input.setSelectionRange(0, selectEnd);

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      row.remove();
      if (onEnd) onEnd();
      this.tree.focus();
      if (value !== null) commit(value);
    };
    input.addEventListener('input', setIcon);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(input.value.trim()); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    });
    input.addEventListener('blur', () => finish(input.value.trim()));
    input.addEventListener('click', (e) => e.stopPropagation());
  }

  async startCreate(dir, isDir) {
    this.tree.hidden = false;
    this.headerTwistie.classList.remove('collapsed');
    let container = this.tree;
    let depth = 0;
    if (dir !== this.folder) {
      const row = this.rows.get(dir);
      if (!row) return;
      if (!this.expanded.has(dir)) await this.setExpanded(row, true);
      container = row.childrenEl;
      depth = row.depth + 1;
    }
    // New folders go at the top, new files after the folders, as in VS Code.
    let before = container.firstChild;
    if (!isDir) {
      while (before && before.querySelector(':scope > .tree-row') && before.querySelector(':scope > .tree-row').entry.isDir) {
        before = before.nextSibling;
      }
    }
    this.inlineInput(container, before, depth, isDir, '', '', 0, async (name) => {
      if (!name) return;
      const err = this.validateName(name);
      if (err) { alert(err); return; }
      const path = joinPath(dir, name.split('/').join(SEP));
      try {
        if (isDir) await window.api.createFolder(path);
        else await window.api.createFile(path);
      } catch (e) {
        alert(errorText(e));
        return;
      }
      this.expandTo(path);
      this.selectedPath = path;
      await this.refresh();
      if (!isDir) this.ws.openFile(path);
    });
  }

  startRename(entry) {
    const row = this.rows.get(entry.path);
    if (!row) return;
    const dot = entry.name.lastIndexOf('.');
    const selectEnd = !entry.isDir && dot > 0 ? dot : entry.name.length;
    row.hidden = true;
    this.inlineInput(row.parentNode, row, row.depth, entry.isDir, entry.name, entry.name, selectEnd, async (name) => {
      if (!name || name === entry.name) return;
      const err = this.validateName(name);
      if (err) { alert(err); return; }
      const newPath = joinPath(dirname(entry.path), name);
      try {
        await window.api.renamePath(entry.path, newPath);
      } catch (e) {
        alert(errorText(e));
        return;
      }
      this.pathMoved(entry.path, newPath);
      await this.refresh();
    }, () => { row.hidden = false; });
  }

  validateName(name) {
    if (name.startsWith('/') || name.startsWith('\\')) return 'A file or folder name cannot start with a slash.';
    if (name.split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..')) return `The name ${name} is not valid.`;
    return null;
  }

  // Expands every folder between the root and path's parent, so path is visible after a refresh.
  expandTo(path) {
    let dir = dirname(path);
    while (isInside(dir, this.folder) && dir !== this.folder) {
      this.expanded.add(dir);
      dir = dirname(dir);
    }
  }

  // Keeps expanded folders, selection and open editors pointing at a moved/renamed path.
  pathMoved(oldPath, newPath) {
    const move = (p) => newPath + p.slice(oldPath.length);
    for (const p of [...this.expanded]) {
      if (isInside(p, oldPath)) { this.expanded.delete(p); this.expanded.add(move(p)); }
    }
    updateWatched();
    if (this.selectedPath && isInside(this.selectedPath, oldPath)) this.selectedPath = move(this.selectedPath);
    for (const t of tabs) if (t.workspace) t.workspace.pathMoved(oldPath, newPath);
  }

  // ---------- clipboard ----------

  setClipboard(entry, cut) {
    fileClipboard = { paths: [entry.path], cut };
    for (const t of tabs) {
      if (!t.workspace) continue;
      for (const [p, row] of t.workspace.explorer.rows) row.classList.toggle('cut', cut && p === entry.path);
    }
  }

  async paste(dir) {
    if (!fileClipboard) return;
    const { paths, cut } = fileClipboard;
    for (const src of paths) {
      try {
        if (cut) {
          const dest = await window.api.movePath(src, dir);
          this.pathMoved(src, dest);
          this.selectedPath = dest;
        } else {
          this.selectedPath = await window.api.copyPath(src, dir);
        }
      } catch (e) {
        alert(errorText(e));
      }
    }
    if (cut) fileClipboard = null;
    if (dir !== this.folder) this.expanded.add(dir);
    for (const t of tabs) if (t.workspace) t.workspace.explorer.refresh();
  }

  // ---------- delete ----------

  async delete(entry) {
    if (!await window.api.confirmTrash(entry.name, entry.isDir)) return;
    try {
      await window.api.trashPath(entry.path);
    } catch (e) {
      alert(errorText(e));
      return;
    }
    for (const t of tabs) if (t.workspace) t.workspace.explorer.refresh();
  }
}
