// First step of the app for the phone: does the way to Google and back work
// here, from the icon too, and does the key renew itself without questions?
import { CLIENT_ID } from './config.js';
import { askGoogle, readAnswer, currentKey, forget, TOKEN_KEY } from './auth.js';

const $ = (id) => document.getElementById(id);
const storage = window.localStorage;
const HINT_KEY = 'calendario.account';
const redirectUri = new URL('./', location.href).href.replace(/[?#].*$/, '');
const API = 'https://www.googleapis.com/calendar/v3';
const fromIcon = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent);

const REASONS = {
  refused: 'Hai annullato l\'accesso. Puoi riprovare.',
  scope: 'Nella pagina di Google spunta tutte le caselle e riprova.',
  ask: 'Google vuole una conferma: premi "Accedi a Google".',
  elsewhere: 'Google è tornato in una finestra diversa da quella di partenza. Prova l\'altro modo.',
  error: 'Google ha risposto con un errore. Riprova.',
};

function say(text, kind = '') {
  $('result').textContent = text;
  $('result').className = kind;
}

function show(...ids) {
  for (const id of ['page', 'window', 'quiet', 'forget']) $(id).hidden = !ids.includes(id);
}

const details = (more) => { $('details').textContent = ['Dettagli', iPhone ? 'iPhone' : 'altro telefono', fromIcon ? 'dall\'icona' : 'dal browser', more].filter(Boolean).join(' · '); };

async function get(path, query = {}) {
  const res = await fetch(`${API}${path}?${new URLSearchParams(query)}`, { headers: { Authorization: `Bearer ${currentKey({ storage })}` } });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/** The key works when Google shows the appointments with it. */
async function readMonth(intro, how) {
  say('Leggo il calendario…');
  show();
  try {
    const now = new Date();
    const [me, month] = await Promise.all([
      get('/users/me/calendarList/primary', { fields: 'id' }),
      get('/calendars/primary/events', {
        singleEvents: 'true', maxResults: '2500', fields: 'items(id)',
        timeMin: new Date(now.getFullYear(), now.getMonth(), 1).toISOString(),
        timeMax: new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(),
      }),
    ]);
    storage.setItem(HINT_KEY, me.id); // which account to renew; it stays on this phone
    const n = month.items?.length ?? 0;
    say(`${intro} Questo mese vedo ${n === 1 ? '1 appuntamento' : `${n} appuntamenti`}.`, 'good');
    show('quiet', 'forget');
  } catch (e) {
    say('Accesso riuscito, ma non riesco a leggere il calendario. Riprova.', 'bad');
    show('page', 'forget');
    how = `${how} · errore ${/^\d+$/.test(e.message) ? e.message : 'di rete'}`;
  }
  details(how);
}

/** Before leaving for Google: in this page. */
function go(quiet) {
  location.assign(askGoogle({ clientId: CLIENT_ID, redirectUri, storage, quiet, hint: quiet ? storage.getItem(HINT_KEY) || '' : '' }));
}

/** In a window of its own, which leaves the key here and closes. */
function goInWindow() {
  const before = storage.getItem(TOKEN_KEY);
  window.open(askGoogle({ clientId: CLIENT_ID, redirectUri, storage, how: 'window' }), '_blank');
  say('Completa l\'accesso nella finestra che si è aperta, poi torna qui.');
  const look = () => {
    if (storage.getItem(TOKEN_KEY) === before || !currentKey({ storage })) return;
    clearInterval(timer);
    readMonth('Accesso riuscito.', 'modo 2');
  };
  const timer = setInterval(look, 700);
}

function start() {
  const answer = readAnswer(location.hash, { storage });
  if (location.hash) history.replaceState(null, '', redirectUri); // the key does not stay in the address
  $('page').addEventListener('click', () => go(false));
  $('window').addEventListener('click', goInWindow);
  $('quiet').addEventListener('click', () => go(true));
  $('forget').addEventListener('click', () => { forget({ storage }); storage.removeItem(HINT_KEY); location.replace(redirectUri); });
  details();
  if (!CLIENT_ID) { say('Non è ancora pronta: manca un ultimo passaggio.'); return; }
  if (answer?.how === 'window') {
    if (answer.ok) { say('Fatto. Chiudi questa finestra e torna al calendario.', 'good'); window.close(); } else { say(REASONS[answer.reason], 'bad'); }
    details('modo 2');
    return;
  }
  if (answer?.ok) { readMonth(answer.quiet ? 'Rinnovo riuscito senza domande.' : 'Accesso riuscito.', answer.quiet ? 'rinnovo' : 'modo 1'); return; }
  if (answer) {
    say(REASONS[answer.reason], 'bad');
    show('page', 'window');
    details(`${answer.quiet ? 'rinnovo' : 'modo 1'} · ${answer.reason}`);
    return;
  }
  if (currentKey({ storage })) { readMonth('Accesso ancora valido.', 'già dentro'); return; }
  if (!fromIcon) {
    const steps = iPhone
      ? ['Apri questa pagina con Safari: serve solo adesso, per mettere l\'icona. Dopo non lo usi più.', 'Tocca il pulsante "Condividi" (il quadrato con la freccia).', 'Scegli "Aggiungi alla schermata Home", poi "Aggiungi".', 'Chiudi Safari e apri "Calendario" dalla nuova icona.']
      : ['Tocca i tre puntini in alto a destra.', 'Scegli "Installa app" o "Aggiungi a schermata Home".', 'Apri "Calendario" dalla nuova icona.'];
    $('install').replaceChildren(...steps.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
    $('install').hidden = false;
    show('page');
    $('page').className = 'plain';
    $('page').textContent = 'Prova qui, senza icona';
    return;
  }
  show('page', 'window');
}

start();
