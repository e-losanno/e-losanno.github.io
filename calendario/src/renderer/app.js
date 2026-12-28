// Widget UI (bozza A, "Mese grande"). Talks to the main process only through
// window.calendarApi. All event-derived text goes through textContent.
import S, { fmt } from '../shared/strings.js';
import { buildMonthGrid, nextEvents } from '../shared/month.js';
import { validateForm, eventToForm } from '../shared/form.js';
import { toLook, feastOn, arrowsFor, isSmall, isLow, listCoversDays, SIDES } from '../shared/look.js';
import { toEmails } from '../shared/people.js';
import { COLOR_CHOICES, EVENT_COLORS } from '../shared/colors.js';
import { REPEATS } from '../shared/recurrence.js';
import { newEventId, localDay, eventDays } from '../shared/events.js';

const api = window.calendarApi;
const tz = (api && api.timeZone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
const $ = (id) => document.getElementById(id);
/** This page is the to-do list in a window of its own, without the calendar. */
const FREE = new URLSearchParams(location.search).get('view') === 'todo';
/** On the phone (see phone/bridge.js): the calendar takes the whole screen. */
const PHONE = api?.phone ?? null;

const NOTICE_MS = 12_000;
const HIDE_LIST_MS = 8_000;
const WINDOW_ANSWERS_MS = 1_000;
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const UPCOMING_ROWS = 3;
const UPCOMING_ROWS_PHONE = 5;
const UPCOMING_ROWS_SMALL = 8; // as many of these as fit
const UPCOMING_ROWS_OUT = 14; // the same, beside the calendar
const TASK_ROWS = 4;
const TASK_ROWS_ALONE = 7; // without the events
const TASK_ROWS_OUT = 14; // as many of these as fit
const WINDOW_MARGIN = 6; // around the calendar, see .wid
const NOTE_MIN = { width: 174, height: 90 };
const GATES = new Set(['setup', 'signin']);
const DEFAULT_COLOR = '#0a5cff';

/** @type {{status: string, lastSync: number|null, events: object[]}} */
let state = { status: 'ok', lastSync: null, events: [], calendars: [], tasks: null };
/** Tasks ticked while the list is open, id → {task, index, done}: they stay in place until it closes. */
const ticked = new Map();
let view = monthOf(today());
/** Overlay views, topmost last. Each is a function that builds its card. */
let stack = [];
/** Status of the gate card currently shown ('setup' | 'signin' | null). */
let gateShown = null;
/** A create/update/remove or credentials-dialog call is in flight. */
let busy = false;
/** Sign-in from the status line ("Riaccedi"): waiting for the browser, last error. */
let reauth = { waiting: false, error: '' };
/** Increases on every sign-in click: only the latest attempt may update the UI. */
let signInSeq = 0;
/** News about app updates, shown for a while in place of the status line. */
let notice = '';
let noticeTimer = null;
let editingTold = false;
/** What is written in the form on screen, to open it again as it is. @type {null|(() => object)} */
let readForm = null;
/** 'events' and 'tasks' are private: shown on request, hidden again when the mouse leaves. */
let listOpen = new Set(); // as asked for
let listShown = new Set(); // as it is
let listJob = Promise.resolve();
/** The sides where the lists open, and what the arrow opens: see look.js. */
let look = toLook();
/** Rooms outside the calendar, as {side, size}: the same for both when they are one list, null when inside. */
let plan = { events: null, tasks: null };
/** Sides where the window has grown for them, and by how much. */
let wings = [];
/** The window is getting or losing a room, on this side at the moment. */
let moving = false;
let movingSide = null;
/** Free on the desktop: only the first line shows. */
let folded = false;
/** Size of the calendar: the window without the room. */
let cal = { width: window.innerWidth, height: window.innerHeight };
let small = false;
let low = false;
let hideListTimer = null;
/** The note while its size changes: its box, in pixels. @type {{width?: number, height: number}|null} */
let sizing = null;
/** @type {{email: string, name: string}[]} */
let people = [];
const readPeople = async () => { people = (await call(() => api.getPeople()))?.people || []; };

// --- small helpers ---

function today() {
  return localDay(Date.now(), tz);
}

function monthOf(dateStr) {
  return { year: Number(dateStr.slice(0, 4)), month0: Number(dateStr.slice(5, 7)) - 1 };
}

const writable = () => state.status === 'ok';

/** createElement with class, text and attributes; never parses HTML. */
function el(tag, opts = {}, ...children) {
  const node = document.createElement(tag);
  if (opts.cls) node.className = opts.cls;
  if (opts.text !== undefined) node.textContent = opts.text;
  for (const [k, v] of Object.entries(opts.attrs || {})) node.setAttribute(k, v);
  if (opts.on) for (const [k, v] of Object.entries(opts.on)) node.addEventListener(k, v);
  for (const c of children) if (c) node.append(c);
  return node;
}

function button(text, cls, onClick, attrs = {}) {
  return el('button', { cls, text, attrs: { type: 'button', ...attrs }, on: { click: onClick } });
}

/** Marks a button as a write action: disabled (with a hint) unless online and idle. */
function writeAction(btn) {
  btn.dataset.write = '1';
  return btn;
}

function syncWriteButtons() {
  for (const b of document.querySelectorAll('[data-write]')) {
    b.disabled = !writable() || busy;
    if (writable()) b.removeAttribute('title');
    else b.title = S.needInternet;
  }
  $('grid').classList.toggle('ro', !writable());
}

const safeColor = (color) => (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color || '') ? color : DEFAULT_COLOR);

/** Paints an element in the event colour; very light colours get dark text. */
function paint(node, color) {
  const c = safeColor(color);
  node.style.setProperty('--c', c);
  const hex = c.length === 4 ? c.slice(1).split('').map((x) => x + x).join('') : c.slice(1);
  const lin = (i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
  node.classList.toggle('dark', lum > 0.5);
}

const timeFmt = new Intl.DateTimeFormat('it-IT', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function hhmm(ms) {
  const p = Object.fromEntries(timeFmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}`;
}

const dowOf = (dateStr) => (new Date(Date.parse(dateStr + 'T12:00:00Z')).getUTCDay() + 6) % 7; // Monday = 0

/** "Lun 4", or "Lun 4 gen" outside the current month. */
function shortDay(dateStr) {
  const d = Number(dateStr.slice(8));
  const label = `${S.weekdaysShort[dowOf(dateStr)]} ${d}`;
  return dateStr.slice(0, 7) === today().slice(0, 7) ? label : `${label} ${S.monthsShort[Number(dateStr.slice(5, 7)) - 1]}`;
}

/** "Giovedì 10 dicembre" (with the year when it is not this year). */
function longDay(dateStr, capital = true) {
  const withYear = dateStr.slice(0, 4) !== today().slice(0, 4);
  const s = new Intl.DateTimeFormat('it-IT', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}),
  }).format(Date.parse(dateStr + 'T12:00:00Z'));
  return capital ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function whenText(ev) {
  if (ev.allDay) {
    const days = eventDays(ev, tz);
    const first = days[0], last = days[days.length - 1];
    return first === last ? `${longDay(first)} · ${S.allDay}` : `${longDay(first)} – ${longDay(last, false)} · ${S.allDay}`;
  }
  const f = eventToForm(ev, tz);
  return f.date === f.endDate
    ? `${longDay(f.date)} · ${f.startTime}–${f.endTime}`
    : `${longDay(f.date)}, ${f.startTime} – ${longDay(f.endDate, false)}, ${f.endTime}`;
}

/** Start time for a list row, or '' for all-day events and events that started on an earlier day. */
function rowTime(ev, day) {
  if (ev.allDay) return '';
  const start = Date.parse(ev.start);
  return localDay(start, tz) === day ? hhmm(start) : '';
}

/** Invitations still to answer, and those refused, look different. */
const answerClass = (ev) => ({ needsAction: 'to-answer', declined: 'refused' })[ev.myStatus] || '';

/** A clickable list row: a bold left column and the coloured event text. */
function eventRow(ev, left, text) {
  const tx = el('span', { cls: 'tx', text });
  tx.style.setProperty('--c', safeColor(ev.color));
  return el('button', { cls: `row ${answerClass(ev)}`, attrs: { type: 'button' }, on: { click: () => openView(detailView(ev)) } },
    el('span', { cls: 'd', text: left }), tx);
}

// --- main view ---

function render() {
  renderHeader();
  if (!FREE) renderArrows(); // first: the days take the room that is left
  renderGrid();
  renderUpcoming();
  renderStatus();
  syncGate();
  syncWriteButtons();
}

function renderHeader() {
  if (FREE) return;
  const name = S.months[view.month0];
  $('month-title').textContent = `${small ? name.slice(0, 3) : name} ${view.year}`;
  $('add').textContent = small ? '+' : S.addEvent;
  const cur = monthOf(today());
  $('today').hidden = cur.year === view.year && cur.month0 === view.month0;
}

function renderGrid() {
  if (FREE) return;
  const grid = $('grid');
  const cells = buildMonthGrid(view.year, view.month0, state.events, today(), tz);
  grid.replaceChildren(...cells.map(cellNode));
  for (const node of grid.children) fitCell(node);
}

function cellNode(c) {
  const node = el('div', { cls: `c${c.inMonth ? '' : ' o'}${c.isToday ? ' t' : ''}${dowOf(c.date) > 4 ? ' we' : ''}`, attrs: { 'data-date': c.date } });
  const feast = feastOn(look.theme, c.date);
  node.append(el('span', { cls: 'n', text: String(c.day), attrs: feast ? { 'data-feast': feast } : {} }));
  c.events.forEach((ev, i) => {
    const label = el('button', {
      cls: `e ${answerClass(ev)}`, text: ev.title, attrs: { type: 'button', title: ev.title },
      on: { click: (e) => { e.stopPropagation(); openView(detailView(ev)); } },
    });
    paint(label, ev.color);
    label.hidden = i >= c.shown.length;
    node.append(label);
  });
  if (c.events.length) {
    const more = el('button', {
      cls: 'more', attrs: { type: 'button' },
      on: { click: (e) => { e.stopPropagation(); openView(dayListView(c.date, c.events)); } },
    });
    node.append(more);
    updateMore(node);
  }
  node.addEventListener('click', () => {
    // The bars of a small window are too thin to click, and those of a phone for a finger: the day opens its list.
    if ((small || PHONE) && c.events.length) openView(dayListView(c.date, c.events));
    else if (writable() && !busy) openView(formView({ date: c.date }), true);
  });
  return node;
}

function updateMore(node) {
  const hiddenCount = node.querySelectorAll('.e[hidden]').length;
  const more = node.querySelector('.more');
  if (!more) return;
  more.textContent = fmt(S.more, { n: hiddenCount });
  more.hidden = hiddenCount === 0;
}

/** Hides labels from the bottom until the cell content fits (small windows, 6-week months). */
function fitCell(node) {
  const labels = [...node.querySelectorAll('.e:not([hidden])')];
  while (labels.length && node.scrollHeight > node.clientHeight + 0.5) {
    labels.pop().hidden = true;
    updateMore(node);
  }
}

const onEdge = ({ side }) => side === 'left' || side === 'right';

/**
 * Every arrow is on the edge of the calendar where its list opens; the one of a list below is under the days.
 * @returns {boolean} whether the days have more or less room than before
 */
function renderArrows() {
  const arrows = arrowsFor(look, !!state.tasks && !PHONE);
  const before = $('widget').className + $('upcoming').className;
  for (const s of ['left', 'right', 'top']) $('widget').classList.toggle(`edge-${s}`, arrows.some((a) => a.side === s));
  $('upcoming').classList.toggle('bare', !arrows.some((a) => a.side === 'bottom'));
  for (const [i, node] of [$('upcoming-toggle'), $('todo-toggle')].entries()) {
    const arrow = arrows[i];
    node.hidden = !arrow;
    if (!arrow) continue;
    const open = arrow.opens.every((k) => listOpen.has(k));
    const [show, hide] = arrow.opens[0] === 'tasks' ? [S.tasks.show, S.tasks.hide] : [S.showUpcoming, S.hideUpcoming];
    node.dataset.side = arrow.side; // it points to where the list opens
    node.classList.toggle('edge', onEdge(arrow));
    const home = $(arrow.side === 'top' ? 'above' : 'below');
    if (node.parentElement !== home) home.append(node);
    node.setAttribute('aria-expanded', String(open));
    node.title = open ? hide : show;
    node.setAttribute('aria-label', node.title);
  }
  return before !== $('widget').className + $('upcoming').className;
}

function renderUpcoming() {
  const line = quick?.field;
  const at = line && line === document.activeElement ? [line.selectionStart, line.selectionEnd] : null;
  drawLists();
  if (!at || !line.isConnected) return;
  line.focus(); // what is being written goes on
  line.setSelectionRange(...at);
}

function drawLists() {
  if (FREE) { renderFree(); return; }
  renderArrows();
  const [list, out, todo] = [$('upcoming'), $('out'), $('todo')];
  while (list.children.length > 1) list.lastChild.remove(); // all but the arrows
  const events = listShown.has('events');
  const tasks = listShown.has('tasks') && !!state.tasks && look.tasksSide !== 'free' && !PHONE;
  const eventsBox = plan.events ? out : list;
  const together = events && plan.tasks?.side === plan.events?.side;
  const tasksBox = together ? eventsBox : plan.tasks ? todo : list;
  const used = [events && eventsBox, tasks && tasksBox];
  for (const [box, room] of [[out, plan.events], [todo, plan.tasks]]) {
    box.replaceChildren();
    box.hidden = !used.includes(box);
    if (room) box.dataset.at = room.side;
  }
  list.classList.toggle('open', used.includes(list));
  const alone = used.includes(todo);
  sizeBox(todo, alone ? plan.tasks : null);

  const rows = events ? eventsSection(eventsBox) : [];
  const taskRows = tasks ? tasksSection(tasksBox, alone && todo.classList.contains('sized') ? Math.ceil(window.innerHeight / 20) : tasksBox !== list ? TASK_ROWS_OUT : events ? TASK_ROWS : TASK_ROWS_ALONE) : [];
  if (tasksBox === eventsBox) fit(eventsBox, rows, taskRows);
  else {
    fit(eventsBox, rows, []);
    fit(tasksBox, [], taskRows);
  }
  if (alone) todo.append(...grips(plan.tasks));
  if (PHONE) renderFree(); // always there, among the sticky notes
}

// --- the size of the note beside the calendar: dragged from its outer edges ---

/** Its box: as large as its rows, or as chosen. */
function sizeBox(box, room) {
  box.classList.toggle('sized', !!room && !!(sizing || room.tall || room.full));
  box.classList.toggle('sizing', !!room && !!sizing);
  box.style.width = room && sizing?.width ? `${sizing.width}px` : '';
  const height = room && (sizing?.height ?? room.tall);
  box.style.height = height ? `${height}px` : '';
}

function grips(room) {
  const grip = (cls, out, end) => {
    const g = el('div', { cls: `grip ${cls}`, attrs: { title: S.tasks.size } });
    g.addEventListener('pointerdown', (e) => startSizing(e, room, out, end));
    g.addEventListener('dblclick', () => queueSize(room, () => api.sizeNote(null)));
    return g;
  };
  return onEdge(room) ? [grip('side', true, false), grip('end', false, true), grip('corner', true, true)] : [grip('side', true, false)];
}

const ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'];
/** @param {boolean} out its width changes, or its height above and below @param {boolean} end its height, beside the calendar */
function startSizing(e, room, out, end) {
  if (e.button !== 0 || sizing || moving) return;
  e.preventDefault();
  const root = document.documentElement;
  const { width, height } = $('todo').getBoundingClientRect();
  // On the screen: the window changes under the pointer.
  const from = { x: e.screenX, y: e.screenY };
  let at = from;
  let ready = null;
  const clamp = (v, min, max) => Math.round(Math.max(min, Math.min(v, max)));
  const wanted = () => {
    const outward = { left: from.x - at.x, right: at.x - from.x, top: from.y - at.y, bottom: at.y - from.y }[room.side];
    const space = grown(room.side) + (room.side === 'bottom' ? -2 : -6);
    if (!onEdge(room)) return { height: clamp(height + outward, NOTE_MIN.height, space) };
    return {
      width: out ? clamp(width + outward, NOTE_MIN.width, space) : Math.round(width),
      height: end ? clamp(height + at.y - from.y, NOTE_MIN.height, window.innerHeight - 12 - grown('top')) : Math.round(height),
    };
  };
  const move = (ev) => {
    at = { x: ev.screenX, y: ev.screenY };
    if (!ready && Math.hypot(at.x - from.x, at.y - from.y) < 4) return; // a click
    if (!ready) {
      root.setPointerCapture(e.pointerId); // not before: a double click has to reach the edge
      sizing = wanted();
      ready = queueSize(room, () => api.stretchNote());
    }
    if (moving) return;
    sizing = wanted();
    renderUpcoming();
  };
  const stop = async () => {
    root.removeEventListener('pointermove', move);
    for (const end of ENDS) root.removeEventListener(end, stop);
    if (!ready) return;
    await ready;
    if (!listShown.has('tasks')) { sizing = null; return; }
    sizing = wanted();
    renderUpcoming();
    // Only what was dragged: scaled screens round the rest, and it would change a little every time.
    const size = !onEdge(room) ? sizing.height + (room.side === 'bottom' ? 2 : 6) : sizing.width + 6;
    const wish = { ...(out ? { size } : {}), ...(end ? { tall: sizing.height } : {}) };
    await queueSize(room, () => api.sizeNote(wish), true);
  };
  root.addEventListener('pointermove', move);
  for (const end of ENDS) root.addEventListener(end, stop);
}

/** Changes the room of the note, after what the lists are doing. @param {boolean} [last] the size is the final one */
function queueSize({ side }, ask, last = false) {
  listJob = listJob.then(async () => {
    const wing = wings.find((w) => w.side === side);
    if (!wing || !listShown.has('tasks')) { sizing = null; return; }
    [moving, movingSide] = [true, side];
    measure();
    const before = inner(side);
    const room = await Promise.race([call(ask), pause(3 * WINDOW_ANSWERS_MS)]);
    // What the window really is counts, also when the answer is late: or the calendar would take the difference.
    let now = inner(side);
    const same = room?.side === side && Math.abs(room.size - wing.size) < 1;
    for (let i = 0; i < 40 && !same; i++) {
      await pause(16);
      const then = now;
      now = inner(side);
      if (now !== before && now === then) break;
    }
    wing.size += now - before;
    if (last) sizing = null;
    if (room?.side === side && !sizing) plan = { ...plan, tasks: room };
    [moving, movingSide] = [false, null];
    redraw();
  }).catch(closeAfterError);
  return listJob;
}

/** The to-do list on its own: in a window on the PC, below the month on the phone. */
function renderFree() {
  const box = $('todo');
  const scrolled = box.querySelector('.rows')?.scrollTop ?? 0;
  box.dataset.at = 'free';
  box.replaceChildren();
  box.hidden = !state.tasks;
  if (!state.tasks) return;
  tasksSection(box, Infinity);
  if (GATES.has(state.status)) box.querySelector('.rows').replaceChildren(el('p', { cls: 'hint', text: S.tasks.signedOut }));
  if (notice && FREE) box.firstChild.append(el('div', { cls: 'notice', text: notice, attrs: { role: 'status' } }));
  box.querySelector('.rows').scrollTop = scrolled;
  syncWriteButtons();
}

function setFolded(value) {
  folded = value;
  document.documentElement.dataset.folded = String(folded);
  renderFree();
  if (folded) tellFold();
}

/** Tells the window whether only the first line shows, and how high that is. */
function tellFold() {
  return call(() => api.foldPostit(folded, $('todo').offsetHeight + 2 * WINDOW_MARGIN));
}

/** Too many for the space: the longer of the two gives way. */
function fit(box, rows, tasks) {
  if (box === $('upcoming') && !small && !low) return; // there the days give way
  while (rows.length + tasks.length > 1 && box.scrollHeight > box.clientHeight + 0.5) {
    (tasks.length >= rows.length ? tasks : rows).pop().remove();
  }
}

/** Appends the coming events to the open list. @returns {HTMLElement[]} their rows */
function eventsSection(box) {
  const inside = box === $('upcoming');
  const t = today();
  const evs = nextEvents(state.events.filter((ev) => ev.myStatus !== 'declined'), Date.now(), !inside ? UPCOMING_ROWS_OUT : small || low ? UPCOMING_ROWS_SMALL : PHONE ? UPCOMING_ROWS_PHONE : UPCOMING_ROWS, tz);
  const rows = evs.map((ev) => {
    const first = eventDays(ev, tz)[0];
    const day = first < t ? t : first;
    const time = rowTime(ev, day);
    const left = (small || PHONE || !inside) && day === t ? S.today : shortDay(day);
    return eventRow(ev, left, time ? `${time} · ${ev.title}` : ev.title);
  });
  if (rows.length) box.append(...rows);
  else box.append(el('div', { cls: 'empty', text: S.noUpcoming }));
  return rows;
}

/** The tasks to show: those to do, and those just ticked where they were. */
function shownTasks() {
  const items = [...state.tasks.items];
  for (const [id, { task, index }] of ticked) {
    if (!items.some((x) => x.id === id)) items.splice(Math.min(index, items.length), 0, task);
  }
  return items;
}

/** Appends the to-do list, on its sticky note, to an open list. @returns {HTMLElement[]} its rows */
function tasksSection(box, max) {
  const { items, error } = state.tasks;
  const text = items.length ? fmt(S.tasks.count, { n: items.length }) : S.tasks.title;
  const add = writeAction(button('+', 'tool', () => writeTask(), { title: S.tasks.add, 'aria-label': S.tasks.add }));
  add.id = 'task-add';
  const note = button('', 'tool icon note-new', () => call(() => api.newNote()), { title: S.notes.add, 'aria-label': S.notes.add });
  const label = FREE ? S.tasks.attach : S.tasks.detach;
  const pin = button('', `tool icon pin${FREE ? '' : ' off'}`, () => {
    if (FREE) { call(() => api.attachTasks()); return; }
    const { x, y, width, height } = (box === $('todo') ? box : paper).getBoundingClientRect();
    call(() => api.detachTasks({ x, y, width, height }));
  }, { title: label, 'aria-label': label });
  const head = FREE
    ? [button('', 'toggle fold', () => { setFolded(!folded); if (!folded) tellFold(); },
      { 'data-side': 'bottom', 'aria-expanded': String(!folded), title: folded ? S.notes.unfold : S.notes.fold, 'aria-label': folded ? S.notes.unfold : S.notes.fold }),
    el('span', { cls: 'tasks-title', text })] // the window is moved from here
    : [button(text, 'tasks-title', () => openView(taskListView()), { title: S.tasks.all })];
  const paper = el('div', { cls: 'paper' }, PHONE
    ? el('div', { cls: 'tasks-head' }, el('span', { cls: 'tasks-title', text }), add)
    : el('div', { cls: 'tasks-head' }, ...head, note, pin, add));
  const list = FREE || PHONE ? el('div', { cls: 'rows' }) : paper;
  if (list !== paper) paper.append(list);
  box.append(paper);
  if (error) {
    list.append(el('div', { cls: 'empty' }, document.createTextNode(`${S.tasks.notReady} `),
      PHONE ? null : button(S.tasks.fix, 'link', () => openView(tasksSetupView()))));
    return [];
  }
  if (quick) list.append(quick.node);
  for (const title of adding) list.append(el('div', { cls: 'task adding' }, el('span', { cls: 'tick' }), el('span', { cls: 'what', text: title })));
  const tasks = shownTasks().slice(0, max);
  if (!tasks.length && !quick && !adding.length) list.append(el('div', { cls: 'empty', text: S.tasks.none }));
  const rows = tasks.map(taskRow);
  list.append(...rows);
  return rows;
}

// --- one more thing to do, written in the list itself ---

/** The line being written, kept through every redraw. @type {{node: HTMLElement, field: HTMLInputElement}|null} */
let quick = null;
/** Written, not in Google yet. @type {string[]} */
let adding = [];

function writeTask(text = '') {
  if (!quick) {
    const field = el('input', { cls: 'what', attrs: { id: 'task-line', type: 'text', maxlength: '1000', autocomplete: 'off', enterkeyhint: 'done', placeholder: S.notes.item, 'aria-label': S.tasks.newTask } });
    quick = { field, node: el('div', { cls: 'task writing' }, el('span', { cls: 'tick' }), field) };
    field.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); addWritten(); }
      if (e.key === 'Escape') { e.stopPropagation(); field.value = ''; field.blur(); }
    });
    field.addEventListener('focus', () => call(() => api.setEditing(true))); // an app update waits
    // A redraw takes the focus away for a moment too.
    field.addEventListener('blur', () => setTimeout(() => {
      if (field === document.activeElement || quick?.field !== field || !document.hasFocus()) return;
      addWritten();
      quick = null;
      call(() => api.setEditing(false));
      redrawTasks();
    }));
  }
  quick.field.value ||= text;
  redrawTasks();
  quick.field.focus();
}

async function addWritten() {
  const title = quick.field.value.trim();
  if (!title || !writable()) return;
  quick.field.value = '';
  adding = [title, ...adding];
  redrawTasks();
  const r = await call(() => api.addTask({ title, due: '', note: '' }));
  adding.splice(adding.indexOf(title), 1);
  redrawTasks();
  if (r?.ok) return;
  writeTask(title); // not lost
  showNotice(r?.error || S.saveFailed);
}

function taskRow(task) {
  const done = !!ticked.get(task.id)?.done;
  const label = fmt(done ? S.tasks.undone : S.tasks.done, { t: task.title });
  const check = writeAction(button('', 'tick', () => tick(task, !done), { role: 'checkbox', 'aria-checked': String(done), 'aria-label': label }));
  const t = today();
  const due = task.due && el('span', { cls: `due${task.due < t ? ' late' : ''}`, text: task.due === t ? S.today : shortDay(task.due) });
  return el('div', { cls: `task${done ? ' done' : ''}` }, check,
    button(task.title, 'what', () => { if (!done) openView(taskFormView(task)); }), due || null);
}

/** Ticked at once on screen, then in Google Tasks; put back if that fails. */
async function tick(task, done) {
  const before = ticked.get(task.id);
  ticked.set(task.id, { task, index: before?.index ?? shownTasks().findIndex((x) => x.id === task.id), done });
  redrawTasks();
  const r = await call(() => api.setTaskDone(task, done));
  if (r?.ok) return;
  if (before) ticked.set(task.id, before);
  else ticked.delete(task.id);
  redrawTasks();
  showNotice(r?.error || S.saveFailed);
}

function redrawTasks() {
  renderUpcoming();
  if (stack.at(-1)?.isTaskList) renderOverlay();
  syncWriteButtons();
}

/** The pattern of a theme ends with the calendar, or with the list when it is open. */
function fitPattern() {
  if (FREE) return;
  const end = $($('upcoming').classList.contains('open') ? 'upcoming' : 'grid').getBoundingClientRect().bottom;
  $('widget').style.setProperty('--pattern-height', `${Math.ceil(end - $('widget').getBoundingClientRect().top)}px`);
}

/** Layout by the size of the calendar, which does not change while the window makes room for the list. */
function measure() {
  if (!moving) {
    cal = { width: window.innerWidth - grown('left') - grown('right'), height: window.innerHeight - grown('top') - grown('bottom') };
  }
  small = !PHONE && isSmall(cal);
  low = isLow(cal);
  const root = document.documentElement;
  root.classList.toggle('narrow', cal.width <= 420);
  root.classList.toggle('small', small);
  root.classList.toggle('low', low);
  root.classList.toggle('covers', listCoversDays(cal));
  if (wings.length) root.dataset.out = wings.map((w) => w.side).join(' ');
  else delete root.dataset.out;
  // The calendar holds on to the edge opposite to the one that moves.
  const hold = (a, b) => (movingSide === a || (movingSide !== b && grown(a) && !grown(b)) ? b : a);
  root.dataset.holdX = hold('left', 'right');
  root.dataset.holdY = hold('top', 'bottom');
  root.style.setProperty('--cal-w', `${cal.width - 2 * WINDOW_MARGIN}px`);
  root.style.setProperty('--cal-h', `${cal.height - 2 * WINDOW_MARGIN}px`);
  for (const s of SIDES) root.style.setProperty(`--${s}`, `${grown(s)}px`);
}

/** What the window has gained on that side. */
function grown(s) {
  return wings.find((w) => w.side === s)?.size ?? 0;
}

const across = (s) => (s === 'left' || s === 'right' ? 'width' : 'height');

function redraw() {
  measure();
  renderHeader();
  renderUpcoming();
  renderGrid(); // the days get more or less room
  fitPattern();
  syncWriteButtons();
}

const inner = (side) => (across(side) === 'width' ? window.innerWidth : window.innerHeight);
const GROWN_MIN = 40; // less than this is not a room

/**
 * Asks for a change of the window and waits until it is done, whatever the size
 * it gets: scaled screens round it, and a zoomed page counts it in other units.
 * @returns {Promise<number>} how much it has grown on that side, negative when it has shrunk
 */
async function resized(side, ask) {
  const before = inner(side);
  await Promise.race([call(ask), pause(WINDOW_ANSWERS_MS)]); // never waits for ever
  let last = before;
  for (let i = 0; i < 40; i++) {
    await pause(16);
    const now = inner(side);
    if (Math.abs(now - before) >= GROWN_MIN && now === last) break;
    last = now;
  }
  return inner(side) - before;
}

/** @param {string[]} [kinds] what to open or close */
function openList(open, kinds = ['events', 'tasks']) {
  clearTimeout(hideListTimer);
  listOpen = new Set(open ? [...listOpen, ...kinds] : [...listOpen].filter((k) => !kinds.includes(k)));
  renderArrows();
  listJob = listJob.then(syncList).catch(closeAfterError);
}

/** Sides where the window did not grow: not tried again while another list is open, that would wait for it. */
const refused = new Set();

/** One at a time: opens or closes the lists, in the window or outside the calendar. */
async function syncList() {
  const wanted = listOpen;
  const more = [...wanted].some((k) => !listShown.has(k));
  if (!more && wanted.size === listShown.size) return;
  if (!wanted.has('tasks')) ticked.clear();
  const next = more ? { events: null, tasks: null, ...(await call(() => api.planList())) } : plan;
  for (const kind of ['events', 'tasks']) if (refused.has(next[kind]?.side)) next[kind] = null; // inside, then
  // The calendar was moved since the first one opened, and there is room elsewhere: all of them again.
  const elsewhere = [...listShown].some((k) => plan[k]?.side !== next[k]?.side);
  const staying = elsewhere ? [] : [...listShown].filter((k) => wanted.has(k));
  listShown = new Set(staying);
  moving = true;
  renderUpcoming();
  const kept = staying.map((k) => plan[k]?.side);
  for (const wing of wings.toReversed()) if (!kept.includes(wing.side)) await shrink(wing);
  plan = next;
  for (const kind of wanted) {
    const room = plan[kind];
    if (!room || !SIDES.includes(room.side) || grown(room.side) || (room.size > 0 && await grow(room))) continue;
    refused.add(room.side);
    for (const k of ['events', 'tasks']) if (plan[k]?.side === room.side) plan[k] = null; // inside, then
  }
  listShown = wanted;
  if (!wanted.size) refused.clear();
  moving = false;
  redraw();
}

/** Everything closed and in its place, so that the next click finds the arrows working. */
async function closeAfterError() {
  listOpen = new Set();
  listShown = new Set();
  sizing = null;
  plan = { events: null, tasks: null };
  await Promise.race([call(() => api.closeList()), pause(WINDOW_ANSWERS_MS)]);
  await pause(100);
  wings = [];
  movingSide = null;
  moving = false;
  try { redraw(); } catch { /* drawn again with the next news */ }
}

/** @returns {Promise<boolean>} false: no room there after all */
async function grow({ side, size }) {
  const wing = { side, size };
  movingSide = side;
  wings.push(wing);
  measure(); // holds the calendar where it is
  const more = await resized(side, () => api.openList(side));
  if (more >= GROWN_MIN) wing.size = more;
  else {
    call(() => api.closeList(side)); // should it come later
    wings = wings.filter((w) => w !== wing);
  }
  movingSide = null;
  return more >= GROWN_MIN;
}

async function shrink({ side }) {
  movingSide = side;
  measure();
  await resized(side, () => api.closeList(side));
  wings = wings.filter((w) => w.side !== side);
  movingSide = null;
  measure();
}

/** HH:MM, with the day in front when it is not today. */
function stamp(ms) {
  const d = localDay(ms, tz);
  return d === today() ? hhmm(ms) : `${Number(d.slice(8))} ${S.monthsShort[Number(d.slice(5, 7)) - 1]} ${hhmm(ms)}`;
}

function renderStatus() {
  if (FREE) return;
  const bar = $('status');
  const { status, lastSync } = state;
  bar.classList.toggle('plain', status === 'ok' && !notice); // only the time of the last update
  if (notice) {
    bar.replaceChildren(el('span', { cls: 'notice', text: notice }));
    return;
  }
  if (status === 'auth') {
    // Stays clickable while waiting: the browser tab may have been closed.
    const b = button(reauth.waiting && !PHONE ? S.reopenBrowser : S.signInAgain, 'reauth', doReauth, { id: 'reauth' });
    const note = reauth.waiting ? el('span', { cls: 'hint', text: PHONE?.texts.leaving ?? S.signingIn })
      : reauth.error ? el('span', { cls: 'err', text: reauth.error }) : '';
    bar.replaceChildren(b, note);
  } else if (status === 'ok') {
    bar.textContent = lastSync ? fmt(S.updatedAt, { t: stamp(lastSync) }) : '';
  } else if (status === 'offline') {
    bar.textContent = lastSync ? fmt(S.staleSince, { t: stamp(lastSync) }) : S.needInternet;
  } else {
    bar.textContent = '';
  }
}

/**
 * Starts a sign-in. Clicking again starts a new one (the main process drops the
 * older, which then answers {ok:false}). Returns null for a superseded attempt.
 */
async function startSignIn() {
  const seq = ++signInSeq;
  const r = await call(() => api.signIn());
  return seq === signInSeq ? r : null;
}

async function doReauth() {
  reauth = { waiting: true, error: '' };
  renderStatus();
  const r = await startSignIn();
  if (r === null) return;
  reauth = { waiting: false, error: (r && !r.ok && r.error) || '' };
  renderStatus();
}

/** Runs an API call; a rejected promise becomes a generic failure. */
async function call(fn) {
  try {
    return await fn();
  } catch {
    return { ok: false, error: S.saveFailed };
  }
}

function goToMonth(year, month0) {
  view = { year, month0 };
  if (listCoversDays(cal) && $('upcoming').classList.contains('open')) openList(false);
  renderHeader();
  renderGrid();
  syncWriteButtons();
  call(() => api.setMonth(year, month0));
}

function shiftMonth(delta) {
  const m = view.year * 12 + view.month0 + delta;
  goToMonth(Math.floor(m / 12), m % 12);
}

/** Date offered by "+ Evento": today in the current month, else the 1st of the month shown. */
function defaultDate() {
  const t = today();
  const first = `${view.year}-${String(view.month0 + 1).padStart(2, '0')}-01`;
  return t.slice(0, 7) === first.slice(0, 7) ? t : first;
}

// --- overlays ---

/** Shows a view on top of the stack; `replace` starts a new stack. */
function openView(build, replace = false) {
  if (busy || gateShown) return;
  if (replace) stack = [];
  stack.push(build);
  renderOverlay();
}

function back() {
  if (busy || gateShown) return;
  stack.pop();
  renderOverlay();
}

/** Escape or a click beside the card: a form only closes with "Annulla", so typed text is never lost by accident. */
function dismiss() {
  const top = stack[stack.length - 1];
  if (top && top.isForm) return;
  back();
}

function closeAll() {
  stack = [];
  renderOverlay();
}

/** Setup and sign-in cover the calendar until the status moves on. */
function syncGate() {
  if (FREE) return; // the calendar asks
  const gate = GATES.has(state.status) ? state.status : null;
  $('widget').classList.toggle('gated', !!gate);
  if (gate === gateShown) return;
  gateShown = gate;
  stack = [];
  renderOverlay();
}

/** Rebuilds the overlay. Only on navigation, never on a state push: typed values and pending saves stay put. */
function renderOverlay() {
  const overlay = $('overlay');
  const editing = !gateShown && stack.some((v) => v.isForm);
  if (editing !== editingTold) {
    editingTold = editing;
    call(() => api.setEditing(editing)); // an app update waits for the form
  }
  if (gateShown) {
    show(overlay, gateView(gateShown), true);
  } else if (stack.length) {
    show(overlay, stack[stack.length - 1](), false);
  } else {
    overlay.hidden = true;
    overlay.replaceChildren();
  }
}

function show(overlay, card, isGate) {
  overlay.classList.toggle('gate-bg', isGate);
  overlay.replaceChildren(card);
  overlay.hidden = false;
  syncWriteButtons();
  const target = card.querySelector('[data-focus]') || card;
  target.focus({ preventScroll: true });
}

function card(cls, ...children) {
  return el('div', { cls: `pop ${cls}`, attrs: { tabindex: '-1' } }, ...children);
}

/** Runs a write call with the button showing `label`; returns the result. */
async function busyCall(btn, label, others, fn) {
  busy = true;
  const text = btn.textContent;
  btn.textContent = label;
  for (const o of others) o.disabled = true;
  syncWriteButtons();
  const r = await call(fn);
  busy = false;
  btn.textContent = text;
  for (const o of others) o.disabled = false;
  syncWriteButtons();
  return r;
}

/** {ok:true} closes everything; an error is shown; {ok:false} without error shows nothing. */
function settle(r, errNode) {
  if (r && r.ok) closeAll();
  else errNode.textContent = (r && r.error) || '';
}

function field(label, input) {
  return el('div', {}, el('label', { text: label, attrs: { for: input.id } }), input);
}

function input(id, type, value) {
  const node = el('input', { attrs: { id, type } });
  node.value = value;
  return node;
}

/** A row of coloured dots with the name of the chosen one. */
function colorPicker(initial) {
  const name = el('span', { cls: 'color-name', text: S.colors[initial] });
  const dots = COLOR_CHOICES.map((id) => {
    const dot = el('input', { attrs: { type: 'radio', name: 'color', value: id, title: S.colors[id], 'aria-label': S.colors[id] } });
    if (id) dot.style.setProperty('--c', safeColor(EVENT_COLORS[id]));
    dot.checked = id === initial;
    dot.addEventListener('change', () => { name.textContent = S.colors[id]; });
    return dot;
  });
  return {
    node: el('div', { cls: 'colors', attrs: { role: 'radiogroup', 'aria-label': S.color } },
      el('div', { cls: 'lbl' }, document.createTextNode(`${S.color}: `), name),
      el('div', { cls: 'dots' }, ...dots)),
    value: () => dots.find((d) => d.checked)?.value ?? '',
    choose(id) {
      for (const d of dots) d.checked = d.value === id;
      name.textContent = S.colors[id];
    },
  };
}

/** @param {[string, string][]} options value and label */
function fillSelect(node, options, value) {
  node.replaceChildren(...options.map(([v, text]) => el('option', { text, attrs: { value: v } })));
  node.value = options.some(([v]) => v === value) ? value : options[0][0];
}

function reminderText(minutes, allDay) {
  return (allDay ? S.reminderAllDay : S.reminderTimed)[minutes] || fmt(S.reminderOther, { n: minutes });
}

/** The choices for the reminder. `initial` is kept even when it is not one of ours. */
function reminderOptions(ev, allDay, initial) {
  const cal = state.calendars.find((c) => (ev ? c.id === ev.calendarId : c.primary));
  // Google does not tell the default of all-day events.
  const known = !allDay && Array.isArray(cal?.popups)
    ? fmt(S.reminderDefaultIs, { t: cal.popups.map((m) => reminderText(m, false)).join(', ') || S.reminderNone })
    : S.reminderDefault;
  const minutes = Object.keys(allDay ? S.reminderAllDay : S.reminderTimed);
  if (/^\d+$/.test(initial) && !minutes.includes(initial)) minutes.push(initial);
  return [
    ['default', known],
    ...(initial === 'keep' ? [['keep', S.reminderKeep]] : []),
    ['none', S.reminderNone],
    ...minutes.map((m) => [m, reminderText(m, allDay)]),
  ];
}

/** The people to invite: those already known with a click, others by their address. */
function guestPicker(ev, chosen) { // `chosen` may hold others too, written before
  const known = [...people, ...(ev?.guests || []).filter((g) => !people.some((p) => p.email === g.email))];
  const boxes = known.map(({ email, name }) => {
    const box = el('input', { attrs: { type: 'checkbox', value: email } });
    box.checked = chosen.includes(email);
    return el('label', { cls: 'guest', attrs: { title: email } }, box, el('span', { text: name || email }));
  });
  const more = input('f-guests', 'text', chosen.filter((e) => !known.some((k) => k.email === e)).join(', '));
  more.placeholder = S.invites.placeholder;
  more.autocomplete = 'off';
  const hint = el('p', { cls: 'told', text: S.invites.told });
  /** @returns {string[]|null} null: an address is wrong */
  const value = () => {
    const others = toEmails(more.value);
    return others && [...new Set([...boxes.map((b) => b.firstChild).filter((b) => b.checked).map((b) => b.value), ...others])];
  };
  const node = el('div', { cls: 'guests' }, el('label', { text: S.invites.field, attrs: { for: 'f-guests' } }), boxes.length ? el('div', { cls: 'guest-list' }, ...boxes) : null, more, hint);
  const show = () => { hint.hidden = value()?.length === 0; };
  node.addEventListener('input', show);
  show();
  return { node, value };
}

/**
 * @param {{ev?: object, date?: string, scope?: 'this'|'all', written?: object, eventId?: string}} what
 *   scope is for an event of a series; `written` is a form left open, as it was
 */
function formView({ ev = null, date = null, scope = 'this', written = null, eventId = ev ? null : newEventId() }) {
  // One id per new-event form: a retry after an uncertain save cannot duplicate it.
  const init = ev ? eventToForm(ev, tz) : {
    title: '', date, endDate: date, allDay: false, startTime: '09:00', endTime: '10:00', note: '', colorId: '',
    reminder: 'default', repeat: '', repeatUntil: '', guests: [],
  };

  const build = () => {
    const v = init;
    const title = input('f-title', 'text', v.title);
    title.dataset.focus = '1';
    title.maxLength = 1024;
    const dateIn = input('f-date', 'date', v.date);
    const endIn = input('f-end-date', 'date', v.endDate || v.date);
    endIn.min = v.date;
    const allDay = el('input', { attrs: { id: 'f-all-day', type: 'checkbox' } });
    allDay.checked = v.allDay;
    const start = input('f-start', 'time', v.startTime);
    const end = input('f-end', 'time', v.endTime);
    const note = el('textarea', { attrs: { id: 'f-note', rows: '2' } });
    note.value = v.note;
    const color = colorPicker(v.colorId || '');
    const guests = ev?.from ? null : guestPicker(ev, written?.guests ?? v.guests); // only who made the event invites
    const times = el('div', { cls: 'two' }, field(S.start, start), field(S.end, end));
    times.hidden = allDay.checked;
    const wholeSeries = scope === 'all';
    const reminder = el('select', { attrs: { id: 'f-reminder' } });
    // The value read from Google only makes sense for the kind of event it was set on.
    const fillReminder = (value) => fillSelect(reminder, reminderOptions(ev, allDay.checked, allDay.checked === v.allDay ? v.reminder : ''), value);
    fillReminder(v.reminder);
    const repeat = el('select', { attrs: { id: 'f-repeat' } });
    fillSelect(repeat, REPEATS.map((r) => [r, S.repeats[r]]), '');
    const until = input('f-until', 'date', '');
    until.min = v.date;
    const untilField = field(S.repeatUntil, until);
    untilField.hidden = true;
    const repeatRow = el('div', { cls: 'two' }, field(S.repeat, repeat), untilField);
    repeatRow.hidden = !!ev?.seriesId;
    repeat.addEventListener('change', () => { untilField.hidden = !repeat.value; });
    const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
    const save = writeAction(el('button', { cls: 'btn ok', text: S.save, attrs: { type: 'submit', id: 'f-save' } }));
    const cancel = button(S.cancel, 'btn', back, { id: 'f-cancel' });

    const read = () => ({
      title: title.value, date: dateIn.value, endDate: endIn.value || dateIn.value, allDay: allDay.checked,
      startTime: start.value, endTime: end.value, note: note.value, colorId: color.value(),
      reminder: reminder.value, repeat: repeat.value, repeatUntil: repeat.value ? until.value : '',
      ...(guests ? { guests: guests.value() } : {}),
    });

    let prevDate = dateIn.value;
    dateIn.addEventListener('change', () => {
      if (!dateIn.value) return;
      if (!endIn.value || endIn.value < dateIn.value || endIn.value === prevDate) endIn.value = dateIn.value;
      endIn.min = until.min = dateIn.value;
      prevDate = dateIn.value;
    });
    start.addEventListener('change', () => {
      // Keep the end after the start on same-day events.
      if (!start.value || endIn.value !== dateIn.value || (end.value && end.value > start.value)) return;
      const [h, m] = start.value.split(':').map(Number);
      const mins = Math.min(h * 60 + m + 60, 23 * 60 + 59);
      end.value = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    });
    allDay.addEventListener('change', () => { times.hidden = allDay.checked; fillReminder(allDay.checked === v.allDay ? v.reminder : 'default'); });
    if (written) {
      for (const [node, name] of [[title, 'title'], [dateIn, 'date'], [endIn, 'endDate'], [start, 'startTime'], [end, 'endTime'], [note, 'note'], [repeat, 'repeat'], [until, 'repeatUntil']]) node.value = written[name];
      endIn.min = until.min = prevDate = dateIn.value;
      allDay.checked = times.hidden = written.allDay;
      untilField.hidden = !repeat.value;
      fillReminder(written.reminder);
      color.choose(written.colorId);
    }
    readForm = () => ({ ev, date, scope, eventId, written: read() });
    const days = el('div', { cls: 'two' }, field(S.date, dateIn), field(S.endDate, endIn));
    const allDayField = el('label', { cls: 'check' }, allDay, document.createTextNode(S.allDay));
    days.hidden = allDayField.hidden = wholeSeries; // the days stay those of the series

    const form = el('form', { cls: 'event-form', attrs: { novalidate: '' } },
      el('h2', { text: ev ? S.editEvent : S.newEvent }),
      wholeSeries ? el('p', { cls: 'hint', text: S.editingAll }) : null,
      field(S.title, title),
      color.node,
      days,
      allDayField,
      times,
      field(S.reminder, reminder),
      repeatRow,
      guests?.node,
      field(S.note, note),
      err,
      el('div', { cls: 'btns' }, cancel, save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const f = read();
      if (f.guests === null) { err.textContent = S.errEmail; return; }
      const valid = validateForm(f);
      if (!valid.ok) { err.textContent = valid.error; return; }
      if (!writable()) return;
      err.textContent = '';
      const r = await busyCall(save, S.saving, [cancel], () => (ev ? api.update(ev, f, scope) : api.create(f, eventId)));
      if (f.guests?.length) readPeople();
      settle(r, err);
    });
    return card('', form);
  };
  build.isForm = true;
  return build;
}

function detailView(ev) {
  return () => {
    const h = el('h2', { text: ev.title });
    h.style.setProperty('--c', safeColor(ev.color));
    const edit = writeAction(button(S.edit, 'btn', () => openView(ev.seriesId ? editSeriesView(ev) : formView({ ev })), { id: 'd-edit' }));
    const del = writeAction(button(S.delete, 'btn danger', () => openView(ev.seriesId ? deleteSeriesView(ev) : confirmView(ev)), { id: 'd-delete' }));
    edit.hidden = del.hidden = !ev.canEdit;
    const close = button(S.close, 'btn', back, { id: 'd-close', 'data-focus': '1' });
    return card('detail',
      h,
      el('p', { cls: 'when', text: whenText(ev) }),
      ev.seriesId ? el('p', { cls: 'series', text: S.repeating }) : null,
      ev.location ? el('p', { cls: 'where', text: ev.location, attrs: { title: S.location } }) : null,
      ev.note ? el('p', { cls: 'note', text: ev.note }) : null,
      ev.from ? answerView(ev) : null,
      ev.guests?.length ? el('p', { cls: 'guests-said', text: `${S.invites.guests}: ${ev.guests.map(guestText).join(', ')}` }) : null,
      el('div', { cls: 'btns' }, del, el('span', { cls: 'grow' }), close, edit));
  };
}

const nameOf = (email, name) => people.find((p) => p.email === email)?.name || name || email;
const guestText = (g) => `${nameOf(g.email, g.name)} (${S.invites.status[g.status] || S.invites.status.needsAction})`;

/** Yes, maybe or no to an invitation. */
function answerView(ev) {
  const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
  const buttons = Object.entries(S.invites.answers).map(([answer, text]) => {
    const b = writeAction(button(text, 'btn', async () => {
      if (busy || ev.myStatus === answer) return;
      err.textContent = '';
      settle(await busyCall(b, S.saving, buttons.filter((x) => x !== b), () => api.respond(ev, answer)), err);
    }, { 'aria-pressed': String(ev.myStatus === answer) }));
    return b;
  });
  return el('div', { cls: 'answer' }, el('p', { text: fmt(S.invites.ask, { name: nameOf(ev.from, '') }) }), el('div', { cls: 'btns' }, ...buttons), err);
}

function editSeriesView(ev) {
  const to = (scope) => () => openView(formView({ ev, scope }));
  return () => card('confirm',
    el('h2', { text: ev.title }),
    el('p', { text: S.askEdit }),
    el('div', { cls: 'choices' },
      writeAction(button(S.onlyThis, 'btn', to('this'), { id: 's-this', 'data-focus': '1' })),
      writeAction(button(S.allOfThem, 'btn', to('all'), { id: 's-all' }))),
    el('div', { cls: 'btns' }, button(S.cancel, 'btn', back, { id: 's-no' })));
}

function deleteSeriesView(ev) {
  return () => {
    const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
    const no = button(S.cancel, 'btn', back, { id: 's-no', 'data-focus': '1' });
    const choice = (label, scope) => {
      const btn = writeAction(button(label, 'btn danger', async () => {
        if (busy) return;
        err.textContent = '';
        settle(await busyCall(btn, S.deleting, [no], () => api.remove(ev, scope)), err);
      }, { id: `s-${scope}` }));
      return btn;
    };
    return card('confirm',
      el('h2', { text: ev.title }),
      el('p', { text: S.askDelete }),
      el('div', { cls: 'choices' }, choice(S.onlyThis, 'this'), choice(S.thisAndNext, 'following'), choice(S.allOfThem, 'all')),
      err,
      el('div', { cls: 'btns' }, no));
  };
}

function confirmView(ev) {
  return () => {
    const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
    const no = button(S.cancel, 'btn', back, { id: 'c-no', 'data-focus': '1' });
    const yes = writeAction(button(S.delete, 'btn danger-fill', async () => {
      if (busy) return;
      err.textContent = '';
      settle(await busyCall(yes, S.deleting, [no], () => api.remove(ev)), err);
    }, { id: 'c-yes' }));
    return card('confirm',
      el('h2', { text: ev.title }),
      el('p', { text: S.confirmDelete }),
      err,
      el('div', { cls: 'btns' }, no, yes));
  };
}

/** @param {object} [task] none for a new one */
function taskFormView(task) {
  const build = () => {
    const title = input('t-title', 'text', task?.title || '');
    title.dataset.focus = '1';
    title.maxLength = 1024;
    const due = input('t-due', 'date', task?.due || '');
    const note = el('textarea', { attrs: { id: 't-note', rows: '2' } });
    note.value = task?.note || '';
    note.maxLength = 8000;
    const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
    const save = writeAction(el('button', { cls: 'btn ok', text: S.save, attrs: { type: 'submit', id: 't-save' } }));
    const cancel = button(S.cancel, 'btn', back, { id: 't-cancel' });
    const del = task ? writeAction(button(S.delete, 'btn danger', () => openView(confirmTaskView(task)), { id: 't-delete' })) : null;
    const form = el('form', { cls: 'event-form', attrs: { novalidate: '' } },
      el('h2', { text: task ? S.tasks.editTask : S.tasks.newTask }),
      field(S.tasks.what, title),
      field(S.tasks.due, due),
      field(S.note, note),
      err,
      el('div', { cls: 'btns' }, del, el('span', { cls: 'grow' }), cancel, save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!title.value.trim()) { err.textContent = S.tasks.errTitle; return; }
      if (!writable()) return;
      err.textContent = '';
      const f = { title: title.value, due: due.value, note: note.value };
      settle(await busyCall(save, S.saving, [cancel, del].filter(Boolean), () => (task ? api.updateTask(task, f) : api.addTask(f))), err);
    });
    return card('', form);
  };
  build.isForm = true;
  return build;
}

function confirmTaskView(task) {
  return () => {
    const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
    const no = button(S.cancel, 'btn', back, { id: 'c-no', 'data-focus': '1' });
    const yes = writeAction(button(S.delete, 'btn danger-fill', async () => {
      if (busy) return;
      err.textContent = '';
      settle(await busyCall(yes, S.deleting, [no], () => api.removeTask(task)), err);
    }, { id: 'c-yes' }));
    return card('confirm', el('h2', { text: task.title }), el('p', { text: S.tasks.confirmDelete }), err, el('div', { cls: 'btns' }, no, yes));
  };
}

function taskListView() {
  const build = () => {
    const tasks = state.tasks ? shownTasks() : [];
    const add = writeAction(button(`+ ${S.tasks.title}`, 'btn ok', () => openView(taskFormView()), { id: 't-add', 'aria-label': S.tasks.add }));
    return card('day-list',
      el('h2', { text: S.tasks.title }),
      el('div', { cls: 'items' }, ...(tasks.length ? tasks.map(taskRow) : [el('p', { text: S.tasks.none })])),
      el('div', { cls: 'btns' }, button(S.close, 'btn', back, { 'data-focus': '1' }), add));
  };
  build.isTaskList = true;
  return build;
}

/** The two steps that give the widget the permission for Google Tasks. */
function tasksSetupView() {
  const build = () => {
    const err = el('div', { cls: 'err', attrs: { role: 'alert' }, text: state.tasks?.error ? S.tasks.apiDisabled : '' });
    const page = button(S.tasks.step1, 'btn', () => call(() => api.openTasksPage()), { id: 't-page', 'data-focus': '1' });
    const signin = button(S.tasks.step2, 'btn ok', async () => {
      err.textContent = '';
      signin.textContent = S.reopenBrowser;
      const seq = ++signInSeq;
      const r = await call(() => api.signInForTasks());
      if (seq !== signInSeq) return; // a newer click took over
      signin.textContent = S.tasks.step2;
      if (!r?.ok) {
        err.textContent = r?.error || '';
        err.parentElement?.scrollTo(0, 0);
        return;
      }
      if (stack.at(-1) === build) closeAll();
      if (!FREE) openList(true);
    }, { id: 't-signin' });
    return card('steps',
      el('h2', { text: S.tasks.turnOn }),
      err, // at the top, in sight in the smallest window too
      el('p', { cls: 'intro', text: S.tasks.turnOnText }),
      page, el('p', { cls: 'hint', text: S.tasks.step1Text }),
      signin, el('p', { cls: 'hint', text: S.tasks.step2Text }),
      el('div', { cls: 'btns' }, button(S.close, 'btn', back, { id: 't-close' })));
  };
  build.isTasksSetup = true;
  return build;
}

function dayListView(date, events) {
  return () => {
    const items = events.map((ev) => {
      const row = eventRow(ev, rowTime(ev, date), ev.title);
      row.classList.add('item');
      return row;
    });
    const add = writeAction(button(S.addEvent, 'btn ok', () => openView(formView({ date })), { id: 'l-add' }));
    return card('day-list',
      el('h2', { text: longDay(date) }),
      el('div', { cls: 'items' }, ...items),
      el('div', { cls: 'btns' }, button(S.close, 'btn', back, { 'data-focus': '1' }), add));
  };
}

/** A button that opens the credentials file dialog; errors go to `err`. */
function chooseButton(text, cls, attrs, err) {
  const b = button(text, cls, async () => {
    if (busy) return;
    err.textContent = '';
    busy = true;
    b.disabled = true;
    const r = await call(() => api.chooseCredentials());
    busy = false;
    b.disabled = false;
    if (!(r && r.ok)) err.textContent = (r && r.error) || '';
  }, attrs);
  return b;
}

function gateView(gate) {
  if (PHONE) return PHONE.gate(ui);
  const err = el('div', { cls: 'err', attrs: { role: 'alert' } });
  if (gate === 'setup') {
    const choose = chooseButton(S.chooseCredentials, 'btn ok', { id: 'choose', 'data-focus': '1' }, err);
    return card('gate', el('p', { text: S.welcome }), choose, err);
  }
  const hint = el('p', { cls: 'hint', text: S.signingIn });
  hint.hidden = true;
  // Stays clickable while waiting: if the browser tab was closed, a second click opens it again.
  const signin = button(S.signIn, 'btn ok', async () => {
    err.textContent = '';
    signin.textContent = S.reopenBrowser;
    hint.hidden = false;
    const r = await startSignIn();
    if (r === null) return; // a newer click took over
    signin.textContent = S.signIn;
    hint.hidden = true;
    if (!(r && r.ok)) err.textContent = (r && r.error) || '';
  }, { id: 'signin', 'data-focus': '1' });
  const other = chooseButton(S.otherCredentials, 'btn link', { id: 'other-credentials' }, err);
  return card('gate', signin, hint, err, other);
}

/** What the cards of the phone are made with. */
const ui = Object.freeze({ el, button, card, back, call, openView });

// --- start ---

function setState(s) {
  const next = s && typeof s === 'object' ? s : {};
  state = {
    status: typeof next.status === 'string' ? next.status : 'offline',
    lastSync: typeof next.lastSync === 'number' ? next.lastSync : null,
    events: Array.isArray(next.events) ? next.events : [],
    calendars: Array.isArray(next.calendars) ? next.calendars : [],
    tasks: next.tasks && Array.isArray(next.tasks.items) ? next.tasks : null,
  };
  if (state.status !== 'auth') reauth = { waiting: false, error: '' };
  render();
  // The to-do list works now: its instructions have done their job.
  if (state.tasks && !state.tasks.error && stack.at(-1)?.isTasksSetup && !busy) closeAll();
}

function init() {
  $('dnames').replaceChildren(...S.weekdays.map((d) => el('div', { cls: 'dn', text: d })));
  const add = writeAction($('add'));
  add.setAttribute('aria-label', S.newEvent);
  // Never replaces an open card (a form being filled in, a detail...).
  add.addEventListener('click', () => { if (!busy && !stack.length) openView(formView({ date: defaultDate() }), true); });
  $('prev').setAttribute('aria-label', S.prevMonth);
  $('prev').title = S.prevMonth;
  $('next').setAttribute('aria-label', S.nextMonth);
  $('next').title = S.nextMonth;
  $('prev').addEventListener('click', () => shiftMonth(-1));
  $('next').addEventListener('click', () => shiftMonth(1));
  $('today').textContent = S.today;
  $('today').addEventListener('click', () => { const t = monthOf(today()); goToMonth(t.year, t.month0); });
  $('upcoming').setAttribute('aria-label', S.upcoming);
  ['upcoming-toggle', 'todo-toggle'].forEach((id, i) => $(id).addEventListener('click', () => {
    const { opens } = arrowsFor(look, !!state.tasks && !PHONE)[i];
    openList(!opens.every((k) => listOpen.has(k)), opens);
  }));
  api.onCloseList(() => openList(false));
  api.onShowTasks(() => openList(true, arrowsFor(look, !!state.tasks && !PHONE).find((a) => a.opens.includes('tasks'))?.opens));
  api.onAskTasks(() => { if (!stack.at(-1)?.isTasksSetup) openView(tasksSetupView()); });
  $('menu')?.addEventListener('click', () => { if (!busy && !stack.length) openView(() => PHONE.menu(ui), true); });
  document.documentElement.addEventListener('mouseleave', () => {
    clearTimeout(hideListTimer);
    if (PHONE) return; // there is no mouse: it closes with its arrow
    hideListTimer = setTimeout(() => {
      if (!FREE) { if (!sizing && !quick) openList(false); }
      else if (ticked.size) { ticked.clear(); renderUpcoming(); }
    }, HIDE_LIST_MS);
  });
  document.documentElement.addEventListener('mouseenter', () => clearTimeout(hideListTimer));
  $('overlay').addEventListener('click', (e) => { if (e.target === e.currentTarget) dismiss(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') dismiss(); });

  // Fit the labels again when the window is resized.
  let pending = false;
  window.addEventListener('resize', () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; if (!moving) redraw(); });
  });
  // Midnight and the upcoming list move on even when no new state arrives.
  let current = monthOf(today());
  setInterval(() => {
    const now = monthOf(today());
    if (now.year !== current.year || now.month0 !== current.month0) {
      // Showing "this month" keeps showing this month; a month the user chose stays.
      if (view.year === current.year && view.month0 === current.month0) goToMonth(now.year, now.month0);
      current = now;
    }
    renderHeader(); renderGrid(); renderUpcoming(); renderStatus(); syncWriteButtons();
  }, 60_000);
}

function showNotice(text) {
  notice = typeof text === 'string' ? text : '';
  renderNotice();
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice = ''; renderNotice(); }, NOTICE_MS);
}

function renderNotice() {
  if (FREE) renderUpcoming();
  else renderStatus();
}

async function start() {
  if (!api) return;
  if (FREE) document.documentElement.dataset.view = 'todo';
  measure();
  init();
  const setLook = (l) => {
    const before = look;
    look = toLook(l);
    const { background, theme, note } = look;
    document.documentElement.dataset.note = note;
    document.documentElement.dataset.bg = background;
    if (['side', 'tasksSide', 'arrow'].some((k) => look[k] !== before[k])) openList(false);
    const themed = document.documentElement.dataset.theme !== theme;
    document.documentElement.dataset.theme = theme;
    const moved = !FREE && renderArrows();
    renderUpcoming(); // a decorated note holds fewer rows
    if (themed && folded) tellFold();
    if (!themed && !moved) return;
    renderGrid(); // the decorations and the arrows take a little room
    fitPattern(); // the grid may move without changing size
    syncWriteButtons();
  };
  api.onLook(setLook);
  // A month with one more week, or a message, moves what is below.
  const below = new ResizeObserver(fitPattern);
  for (const id of ['grid', 'upcoming', 'status']) below.observe($(id));
  api.onNotice(showNotice);
  if (FREE) api.onFold((v) => { if (v !== folded) { setFolded(v); tellFold(); } });
  setLook(await call(() => api.getLook()));
  readPeople();
  if (FREE) setFolded((await call(() => api.getPostit()))?.folded === true);
  let pushed = false;
  api.onState((s) => { pushed = true; setState(s); });
  const s = await call(() => api.getState());
  if (!pushed) setState(s);
  if (PHONE) {
    // The page leaves for Google now and then, and opens again as it was.
    PHONE.onLeave(() => ({ view, form: stack.at(-1)?.isForm ? readForm?.() : null }));
    const left = PHONE.left();
    if (left) goToMonth(left.view.year, left.view.month0);
    if (left?.form) openView(formView(left.form), true);
  }
  console.log('calendar-ready');
}

start();
