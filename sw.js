// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Stephen Wilson (Tessella)
// Tessella offline service worker: precaches the Studio, Showcase, Sound Editor, Manual, melodee.wasm,
// and every tune cart in showcase/tunes.json so the whole instrument plays with no connection.
// Never calls skipWaiting() automatically: waits for the user's "Reload to update" click so a live session
// is never interrupted mid-performance.
// Network first: online, every request asks the server (revalidating, so an unchanged file costs a 304) and
// refreshes the cache; the cache answers only offline. A cache-first worker would serve a returning visitor
// the old pages and tune list for ever, since the browser looks for a new worker only when sw.js changes.

const CACHE_VERSION = "tessella-v4";

const APP_SHELL = [
  "./",
  "index.html",
  "logo.svg",
  "manifest.webmanifest",
  "pwa.js",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "sim/",
  "sim/index.html",
  "sim/worklet.js",
  "sim/melodee.wasm",
  "sim/share.js",
  "sim/library.js",
  "sim/logo.svg",
  "sim/TUTORIAL.md",
  "showcase/",
  "showcase/index.html",
  "showcase/tunes.json",
  "editor/",
  "editor/index.html",
  "editor/fm1backup.js",
  "editor/fukiai.ttf",
  "manual/",
  "manual/index.html",
  "manual/sound_engines_infographic.html",
  "manual/sound_engines_infographic.png",
  "TESSELLA_MANUAL.md",
  "TUTORIAL.md",
];

function scopeUrl(rel) {
  return new URL(rel, self.registration.scope).href;
}

async function precacheList(cache, relPaths) {
  await Promise.all(
    relPaths.map(async (rel) => {
      const url = scopeUrl(rel);
      try {
        const res = await fetch(new Request(url, { cache: "reload" }));
        if (res && res.ok) await cache.put(url, res);
      } catch {
        // Best-effort for optional/transient assets; core shell items are retried on demand.
      }
    })
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      await precacheList(cache, APP_SHELL);
      try {
        const catRes = await cache.match(scopeUrl("showcase/tunes.json"));
        if (catRes) {
          const catalog = await catRes.json();
          const tuneAssets = [];
          for (const t of catalog.tunes || []) {
            if (t.file) tuneAssets.push(`sim/demos/${t.file}`);
            if (t.cover) tuneAssets.push(`showcase/${t.cover}`);
            if (t.banner) tuneAssets.push(`showcase/${t.banner}`);
          }
          await precacheList(cache, tuneAssets);
        }
      } catch {
        // If catalog parsing fails, app shell is still cached.
      }
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith("tessella-") && k !== CACHE_VERSION)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(self.registration.scope)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_VERSION);
      try {
        const res = await fetch(req, { cache: "no-cache" });
        if (res && res.ok && res.type === "basic") {
          cache.put(req, res.clone());
        }
        return res;
      } catch (err) {
        const cached = await cache.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === "navigate") {
          const fallback =
            (await cache.match(scopeUrl("sim/index.html"))) ||
            (await cache.match(scopeUrl("index.html")));
          if (fallback) return fallback;
        }
        throw err;
      }
    })()
  );
});
