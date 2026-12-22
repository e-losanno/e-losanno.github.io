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
  openList: (side) => ipcRenderer.invoke('openList', side),
  closeList: (side) => ipcRenderer.invoke('closeList', side),
  stretchNote: () => ipcRenderer.invoke('stretchNote'),
  sizeNote: (wanted) => ipcRenderer.invoke('sizeNote', wanted),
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
  addTask: (form) => ipcRenderer.invoke('addTask', form),
  updateTask: (task, form) => ipcRenderer.invoke('updateTask', task, form),
  setTaskDone: (task, done) => ipcRenderer.invoke('setTaskDone', task, done),
  removeTask: (task) => ipcRenderer.invoke('removeTask', task),
  openTasksPage: () => ipcRenderer.invoke('openTasksPage'),
  signInForTasks: () => ipcRenderer.invoke('signInForTasks'),
  /** The menu asks for the to-do list and the permission is missing. */
  onAskTasks: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('askTasks', () => cb());
  },
  /** The to-do list becomes a window of its own, or goes back to the calendar. */
  detachTasks: (rect) => ipcRenderer.invoke('detachTasks', rect),
  attachTasks: () => ipcRenderer.invoke('attachTasks'),
  onShowTasks: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('showTasks', () => cb());
  },
  // In the window of a sticky note:
  getPostit: () => ipcRenderer.invoke('getPostit'),
  foldPostit: (folded, height) => ipcRenderer.invoke('foldPostit', folded, height),
  onNote: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('note', (_event, note) => cb(note));
  },
  writeNote: (text) => ipcRenderer.invoke('writeNote', text),
  colorNote: (color) => ipcRenderer.invoke('colorNote', color),
  removeNote: () => ipcRenderer.invoke('removeNote'),
  newNote: () => ipcRenderer.invoke('newNote'),
  openNote: () => ipcRenderer.invoke('openNote'),
  sendNote: (to) => ipcRenderer.invoke('sendNote', to),
  onFold: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('fold', (_event, folded) => cb(folded === true));
  },
  // The people to invite and to write to:
  getPeople: () => ipcRenderer.invoke('getPeople'),
  forgetPerson: (email) => ipcRenderer.invoke('forgetPerson', email),
  respond: (ev, answer) => ipcRenderer.invoke('respond', ev, answer),
  refresh: () => ipcRenderer.invoke('refresh'),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});
