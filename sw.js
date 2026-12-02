// Service worker : permet l'installation et l'ouverture hors ligne.
// Stratégie : réseau d'abord pour les fichiers de l'appli (toujours à jour),
// cache en secours ; cache d'abord pour la bibliothèque Supabase (CDN).
// Les appels à la base de données ne sont jamais mis en cache.

const VERSION = "v2";
const SHELL = "shell-" + VERSION;
const CDN = "cdn-" + VERSION;
const FILES = ["/", "/index.html", "/styles.css", "/app.js", "/config.js", "/manifest.webmanifest",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== CDN).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.hostname === "cdn.jsdelivr.net") {
    e.respondWith(
      caches.open(CDN).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) c.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return; // Supabase, etc. : pas de cache

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && !url.search) caches.open(SHELL).then((c) => c.put(req, res.clone()));
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: true });
        if (hit) return hit;
        if (req.mode === "navigate") return caches.match("/index.html");
        return Response.error();
      })
  );
});
