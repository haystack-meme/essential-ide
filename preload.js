const { contextBridge, ipcRenderer, webFrame } = require('electron');

// The page's handler for the most recently shown context menu.
let contextMenuHandler = null;
ipcRenderer.on('context-menu-command', (_e, id) => { if (contextMenuHandler) contextMenuHandler(id); });

contextBridge.exposeInMainWorld('api', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  readDir: (dir) => ipcRenderer.invoke('read-dir', dir),
  readFile: (file) => ipcRenderer.invoke('read-file', file),
  writeFile: (file, text, expectedVersion) => ipcRenderer.invoke('write-file', file, text, expectedVersion),
  confirmSaveConflict: (name) => ipcRenderer.invoke('confirm-save-conflict', name),
  setWatched: (paths) => ipcRenderer.send('set-watched', paths),
  onFsEvent: (fn) => ipcRenderer.on('fs-event', (_e, type, p) => fn(type, p)),
  iconManifest: () => ipcRenderer.invoke('icon-manifest'),
  platform: process.platform,
  setTitleBarColors: (color, symbolColor) => ipcRenderer.send('set-title-bar-colors', color, symbolColor),
  popupMenu: (x, y) => ipcRenderer.send('popup-menu', x, y),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSetting: (key, value) => ipcRenderer.send('set-setting', key, value),
  onSettingsChanged: (fn) => ipcRenderer.on('settings-changed', (_e, s) => fn(s)),
  openFileWindow: (file) => ipcRenderer.send('open-file-window', file),
  prettierOptions: () => ipcRenderer.invoke('prettier-options'),
  format: (text, filepath, options) => ipcRenderer.invoke('format', text, filepath, options),
  setZoomLevel: (level) => {
    webFrame.setZoomLevel(level);
    ipcRenderer.send('set-title-bar-height', Math.round(35 * webFrame.getZoomFactor()));
  },
  createFile: (p) => ipcRenderer.invoke('create-file', p),
  createFolder: (p) => ipcRenderer.invoke('create-folder', p),
  renamePath: (from, to) => ipcRenderer.invoke('rename-path', from, to),
  copyPath: (src, destDir) => ipcRenderer.invoke('copy-path', src, destDir),
  movePath: (src, destDir) => ipcRenderer.invoke('move-path', src, destDir),
  confirmTrash: (name, isDir) => ipcRenderer.invoke('confirm-trash', name, isDir),
  trashPath: (p) => ipcRenderer.invoke('trash-path', p),
  showItemInFolder: (p) => ipcRenderer.send('show-item-in-folder', p),
  writeClipboard: (text) => ipcRenderer.send('write-clipboard', text),
  contextMenu: (items, onCommand) => {
    contextMenuHandler = onCommand;
    ipcRenderer.send('context-menu', items);
  },
  setUnsaved: (value) => ipcRenderer.send('set-unsaved', value),
});
