// Italian UI strings.
const S = {
  untitled: '(senza titolo)',
  more: '+{n} altri',
  newEvent: 'Nuovo evento',
  editEvent: 'Modifica evento',
  save: 'Salva',
  cancel: 'Annulla',
  delete: 'Elimina',
  edit: 'Modifica',
  allDay: 'Tutto il giorno',
  title: 'Titolo',
  date: 'Data',
  start: 'Inizio',
  end: 'Fine',
  note: 'Nota',
  endDate: 'Fino al',
  confirmDelete: 'Vuoi eliminare questo evento?',
  needInternet: 'Serve internet per salvare',
  updatedAt: 'Aggiornato alle {t}',
  staleSince: 'Non aggiornato da {t}',
  signInAgain: 'Riaccedi a Google',
  signIn: 'Accedi a Google',
  signInFailed: 'Accesso a Google non riuscito. Riprova.',
  missingScope: 'Nella pagina di Google spunta tutte le caselle (o «Seleziona tutto») e riprova.',
  apiDisabled: 'Attiva «Google Calendar API» nel tuo progetto Google Cloud (Guida 1, parte B) e riprova.',
  chooseCredentials: 'Scegli il file delle credenziali',
  otherCredentials: 'Usa un altro file delle credenziali',
  reopenBrowser: 'Riapri il browser',
  welcome: 'Benvenuta! Per iniziare scegli il file delle credenziali che hai scaricato da Google.',
  badCredentials: 'Questo file non è quello giusto: serve il file JSON di un client "App desktop".',
  fromGmailReadonly: 'Questo evento è gestito da Gmail: modificalo da Google Calendar.',
  forbidden: 'Google non permette di modificare questo evento.',
  busy: 'Salvataggio in corso, attendi.',
  gone: 'Questo evento non esiste più: forse è stato eliminato da un altro dispositivo.',
  saveFailed: 'Non sono riuscito a salvare. Riprova tra poco.',
  saveUncertain: "Connessione persa durante il salvataggio. Riprova: l'evento non verrà duplicato.",
  errTitle: 'Scrivi un titolo',
  errEndDate: "La data di fine deve essere uguale o dopo l'inizio",
  errTime: "L'ora di fine deve essere dopo l'inizio",
  addEvent: '+ Evento',
  saving: 'Salvataggio…',
  deleting: 'Eliminazione…',
  close: 'Chiudi',
  today: 'Oggi',
  prevMonth: 'Mese precedente',
  nextMonth: 'Mese successivo',
  upcoming: 'Prossimi appuntamenti',
  noUpcoming: 'Nessun appuntamento in arrivo',
  location: 'Luogo',
  signingIn: "Completa l'accesso nel browser…",
  update: {
    checking: 'Cerco una versione nuova…',
    none: 'Hai già la versione più recente ({v})',
    downloading: 'Scarico la versione {v}: {p}%',
    installing: 'Installo la versione {v}: il widget si riapre da solo',
    afterForm: "Versione nuova pronta: la installo quando chiudi l'evento",
    failed: 'Aggiornamento non riuscito. Riprova più tardi.',
  },
  tray: {
    version: 'Versione {v}',
    refresh: 'Aggiorna ora',
    size: 'Dimensione',
    sizes: { small: 'Piccolo', medium: 'Medio', large: 'Grande' },
    background: 'Sfondo',
    backgrounds: { clear: 'Trasparente', light: 'Semitrasparente', solid: 'Bianco' },
    autostart: 'Avvia con Windows',
    signOut: 'Disconnetti account',
    quit: 'Esci',
  },
  months: [
    'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre',
  ],
  weekdays: ['L', 'M', 'M', 'G', 'V', 'S', 'D'],
  weekdaysShort: ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'],
  monthsShort: ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'],
};

/**
 * Replaces {name} placeholders; unknown placeholders are left as they are.
 * @param {string} template
 * @param {Record<string, string|number>} vars
 */
export function fmt(template, vars) {
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

export default S;
