// v6: clear stale caches on install/activate and always prefer network
const CACHE_NAME = 'canvas-study-studio-v6';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', event => {
  const url = event.request.url;
  if (event.request.method !== 'GET' || url.includes('localhost') || url.includes('127.0.0.1') || url.includes('googleapis.com') || url.includes('openai.com')) {
    return;
  }
  event.respondWith(fetch(event.request));
});
