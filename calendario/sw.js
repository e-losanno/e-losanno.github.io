// Keeps the page on the phone, so that it opens at once and without internet.
// VERSION and FILES are written by scripts/build-phone.mjs.
const VERSION = 'fc1ac8bbfb73';
const FILES = ["./","access.js","auth.js","bridge.js","cards.js","config.js","early.js","icons/180.png","icons/192.png","icons/512-full.png","icons/512.png","manifest.webmanifest","notes.js","src/main/core.js","src/main/errors.js","src/main/gcal.js","src/main/google.js","src/main/notes.js","src/main/post.js","src/main/sync.js","src/main/tasks.js","src/renderer/app.js","src/renderer/checklist.js","src/renderer/garland.svg","src/renderer/note-new.svg","src/renderer/note-view.js","src/renderer/phone.css","src/renderer/pin.svg","src/renderer/send.svg","src/renderer/snow.svg","src/renderer/styles.css","src/renderer/themes.css","src/renderer/themes/autumn-pattern.svg","src/renderer/themes/autumn-strip.svg","src/renderer/themes/easter-pattern.svg","src/renderer/themes/easter-strip.svg","src/renderer/themes/forest-pattern.svg","src/renderer/themes/forest-strip.svg","src/renderer/themes/galaxy-pattern.svg","src/renderer/themes/galaxy-strip.svg","src/renderer/themes/halloween-pattern.svg","src/renderer/themes/halloween-strip.svg","src/renderer/themes/luxury-strip.svg","src/renderer/themes/rings-pattern.svg","src/renderer/themes/rings-strip.svg","src/renderer/themes/summer-pattern.svg","src/renderer/themes/summer-strip.svg","src/renderer/themes/wizards-pattern.svg","src/renderer/themes/wizards-strip.svg","src/renderer/trash.svg","src/shared/checklist.js","src/shared/colors.js","src/shared/events.js","src/shared/form.js","src/shared/look.js","src/shared/month.js","src/shared/people.js","src/shared/recurrence.js","src/shared/strings.js","store.js","texts.js","touch.js"];
const NAME = `calendario-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(NAME);
    // The version in the address: never an older copy kept along the way.
    await Promise.all(FILES.map(async (f) => {
      const res = await fetch(`${f}?v=${VERSION}`, { cache: 'reload' });
      if (!res.ok) throw new Error(`${f}: ${res.status}`);
      await cache.put(new URL(f, self.registration.scope).href, res);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('calendario-') && name !== NAME) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return; // Google: never through here
  const page = e.request.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(NAME);
    return (await cache.match(page ? self.registration.scope : url.origin + url.pathname)) ?? fetch(e.request);
  })());
});
