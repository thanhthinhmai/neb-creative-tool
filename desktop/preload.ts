// The setup window's only way to the main process (desktop/setup.html → desktop/main.ts).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('setup', {
  info: () => ipcRenderer.invoke('setup:info'),
  chooseFolder: (current: string) => ipcRenderer.invoke('setup:folder', current),
  chooseFile: (kind: 'dump' | 'accounts') => ipcRenderer.invoke('setup:file', kind),
  testServer: (url: string) => ipcRenderer.invoke('setup:test', url),
  finish: (choice: unknown) => ipcRenderer.invoke('setup:finish', choice),
});
