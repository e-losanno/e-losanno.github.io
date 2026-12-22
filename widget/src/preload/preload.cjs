// Bridge between the sandboxed renderer and the main process. This object is
// the only API the renderer uses.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('calendarApi', {
  getState: () => ipcRenderer.invoke('getState'),
  onState: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('state', (_event, state) => cb(state));
  },
  getLook: () => ipcRenderer.invoke('getLook'),
  onLook: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('look', (_event, look) => cb(look));
  },
  onNotice: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('notice', (_event, text) => cb(text));
  },
  /** Where the list would open outside the calendar, or null for inside. */
  planList: () => ipcRenderer.invoke('planList'),
  openList: () => ipcRenderer.invoke('openList'),
  closeList: () => ipcRenderer.invoke('closeList'),
  onCloseList: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('closeList', () => cb());
  },
  setEditing: (editing) => ipcRenderer.invoke('setEditing', editing),
  setMonth: (year, month0) => ipcRenderer.invoke('setMonth', year, month0),
  chooseCredentials: () => ipcRenderer.invoke('chooseCredentials'),
  signIn: () => ipcRenderer.invoke('signIn'),
  create: (form, eventId) => ipcRenderer.invoke('create', form, eventId),
  update: (ev, form, scope) => ipcRenderer.invoke('update', ev, form, scope),
  remove: (ev, scope) => ipcRenderer.invoke('remove', ev, scope),
  refresh: () => ipcRenderer.invoke('refresh'),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});
