// The setup and license windows' only way to the main process (desktop/setup.html, license.html → desktop/main.ts).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('setup', {
  info: (dir?: string) => ipcRenderer.invoke('setup:info', dir),
  chooseFolder: (current: string) => ipcRenderer.invoke('setup:folder', current),
  chooseFile: (kind: 'dump' | 'accounts') => ipcRenderer.invoke('setup:file', kind),
  testServer: (url: string) => ipcRenderer.invoke('setup:test', url),
  finish: (choice: unknown) => ipcRenderer.invoke('setup:finish', choice),
});

// The license window (desktop/license.html).
contextBridge.exposeInMainWorld('license', {
  info: () => ipcRenderer.invoke('license:info'),
  activate: (key: string) => ipcRenderer.invoke('license:activate', key),
  later: () => ipcRenderer.invoke('license:later'),
  quit: () => ipcRenderer.invoke('license:quit'),
});
