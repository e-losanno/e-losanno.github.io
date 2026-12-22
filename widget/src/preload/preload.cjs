// Bridge between the sandboxed renderer and the main process. This object is
// the only API the renderer uses.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('calendarApi', {
  getState: () => ipcRenderer.invoke('getState'),
  onState: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('state', (_event, state) => cb(state));
  },
  getBackground: () => ipcRenderer.invoke('getBackground'),
  onBackground: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('background', (_event, background) => cb(background));
  },
  onNotice: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('notice', (_event, text) => cb(text));
  },
  setEditing: (editing) => ipcRenderer.invoke('setEditing', editing),
  setMonth: (year, month0) => ipcRenderer.invoke('setMonth', year, month0),
  chooseCredentials: () => ipcRenderer.invoke('chooseCredentials'),
  signIn: () => ipcRenderer.invoke('signIn'),
  create: (form, eventId) => ipcRenderer.invoke('create', form, eventId),
  update: (ev, form) => ipcRenderer.invoke('update', ev, form),
  remove: (ev) => ipcRenderer.invoke('remove', ev),
  refresh: () => ipcRenderer.invoke('refresh'),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});
