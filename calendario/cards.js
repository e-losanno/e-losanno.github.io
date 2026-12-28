// The cards that only the phone has: the first access, and the settings. The
// page draws them with its own pieces (`ui`, see app.js).
import S from './src/shared/strings.js';
import { THEMES } from './src/shared/look.js';
import { T } from './texts.js';

/**
 * @param {object} deps
 * @param {boolean} deps.installed opened from its icon
 * @param {boolean} deps.iPhone
 * @param {() => string} deps.problem what went wrong at the last sign-in
 * @param {(can: (add: () => void) => void) => void} deps.onInstall calls back where the browser can add the icon with one tap
 */
export function gateCard({ el, button, card, call }, { installed, iPhone, problem, onInstall, signIn }) {
  const err = el('div', { cls: 'err', text: problem(), attrs: { role: 'alert' } });
  const enter = button(T.signIn, 'btn ok', async () => {
    err.textContent = '';
    enter.disabled = true;
    enter.textContent = T.leaving;
    const r = await call(signIn);
    enter.disabled = false;
    enter.textContent = T.signIn;
    err.textContent = r?.error || '';
  }, { id: 'signin', 'data-focus': '1' });
  const signInCard = [el('p', { text: T.welcome }), enter, err, el('p', { cls: 'hint', text: T.boxes }), privacy(el)];
  if (installed) return card('gate', ...signInCard);

  const how = el('div', {}, el('ol', {}, ...(iPhone ? T.iPhone : T.others).map((text) => el('li', { text }))));
  const node = card('gate install', el('h2', { text: T.install }), how,
    button(T.here, 'btn link', () => node.replaceWith(card('gate', ...signInCard)), { id: 'here' }));
  onInstall((add) => how.replaceChildren(button(T.installNow, 'btn ok', add, { id: 'install' })));
  return node;
}

const privacy = (el) => el('p', { cls: 'privacy' }, el('a', { text: T.privacy, attrs: { href: '../privacy.html', target: '_blank', rel: 'noopener' } }));

export function menuCard(ui, { theme, setTheme, refresh, signOut, signedIn, unsaved, notesShown, showNotes }) {
  const { el, button, card, back, openView } = ui;
  const themes = THEMES.map((id) => {
    const b = button(S.tray.themes[id], 'theme', () => {
      setTheme(id);
      for (const x of themes) x.setAttribute('aria-checked', String(x === b));
    }, { role: 'radio', 'aria-checked': String(id === theme()), 'data-theme': id });
    return b;
  });
  const shown = el('input', { attrs: { type: 'checkbox', id: 'm-notes' }, on: { change: () => showNotes(shown.checked) } });
  shown.checked = notesShown();
  return card('settings',
    el('h2', { text: T.settings }),
    el('h3', { text: T.theme }),
    el('div', { cls: 'themes', attrs: { role: 'radiogroup', 'aria-label': T.theme } }, ...themes),
    el('label', { cls: 'check' }, shown, el('span', { text: T.notes.show })),
    signedIn() ? button(T.refresh, 'btn', () => { back(); refresh(); }, { id: 'm-refresh' }) : null,
    signedIn() ? button(T.signOut, 'btn danger', () => openView(() => card('confirm', el('p', { text: T.askSignOut }), unsaved() ? el('p', { cls: 'err', text: T.notes.unsaved }) : null,
      el('div', { cls: 'btns' }, button(T.stay, 'btn', back, { 'data-focus': '1' }), button(T.leave, 'btn danger-fill', signOut, { id: 'm-leave' })))), { id: 'm-out' }) : null,
    privacy(el),
    el('div', { cls: 'btns' }, button(T.close, 'btn ok', back, { id: 'm-close', 'data-focus': '1' })));
}
