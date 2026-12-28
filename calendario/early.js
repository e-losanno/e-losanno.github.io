// Before anything is drawn: the colours of the chosen theme, so that a dark one does not flash white.
(() => {
  const root = document.documentElement;
  try {
    const { theme } = JSON.parse(localStorage.getItem('calendario.impostazioni')) || {};
    if (typeof theme === 'string') root.dataset.theme = theme;
  } catch { /* the usual colours */ }
  window.paintBar = () => {
    const panel = getComputedStyle(root).getPropertyValue('--panel').trim();
    document.querySelector('meta[name=theme-color]').content = panel ? `rgb(${panel})` : '#ffffff';
  };
  window.paintBar();
})();
