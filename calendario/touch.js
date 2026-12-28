// Gestures of a phone: a finger across the days changes the month, and "back"
// closes the card on screen instead of leaving the calendar.
const FAR = 55;
const QUICK_MS = 700;

export function watchTouch() {
  const $ = (id) => document.getElementById(id);
  let from = null;
  $('grid').addEventListener('touchstart', (e) => {
    const [t] = e.touches;
    from = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
  }, { passive: true });
  $('grid').addEventListener('touchend', (e) => {
    if (!from) return;
    const [t] = e.changedTouches;
    const dx = t.clientX - from.x;
    if (Math.abs(dx) > FAR && Math.abs(dx) > 2 * Math.abs(t.clientY - from.y) && e.timeStamp - from.at < QUICK_MS) $(dx < 0 ? 'next' : 'prev').click();
    from = null;
  }, { passive: true });

  const overlay = $('overlay');
  const cardOpen = () => !overlay.hidden && !overlay.classList.contains('gate-bg');
  let step = false; // the browser has a step to go back to
  new MutationObserver(() => {
    if (cardOpen() === step) return;
    step = !step;
    if (step) history.pushState({ card: true }, '');
    else if (history.state?.card) history.back();
  }).observe(overlay, { attributes: true, attributeFilter: ['hidden', 'class'] });
  window.addEventListener('popstate', () => {
    if (!step) return;
    step = false;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    if (!cardOpen()) return; // the card before it, or a form, which only closes with its button
    step = true;
    history.pushState({ card: true }, '');
  });
}
