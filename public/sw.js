/* CurveScan offline shell. Image data is never written to these caches. */
const CACHE_PREFIX = "curvescan-";
const APP_CACHE = `${CACHE_PREFIX}app-v1`;
const HEAVY_CACHE = `${CACHE_PREFIX}heavy-c6a91a11`;
const ROOT_URL = new URL("./", self.location.href);
const STATIC_PATHS = [
  "./manifest.webmanifest",
  "./icons/favicon-32.png",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

function inAppScope(url) {
  return url.origin === ROOT_URL.origin && url.pathname.startsWith(ROOT_URL.pathname);
}

async function cacheInitialShell() {
  const cache = await caches.open(APP_CACHE);
  const rootResponse = await fetch(ROOT_URL.href, { cache: "reload" });
  if (!rootResponse.ok) throw new Error("Could not cache the application shell.");

  const html = await rootResponse.clone().text();
  await cache.put(ROOT_URL.href, rootResponse);
  const urls = new Set(STATIC_PATHS.map((path) => new URL(path, ROOT_URL).href));
  for (const match of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/gu)) {
    const url = new URL(match[1], ROOT_URL);
    if (inAppScope(url) && url.href !== self.location.href) urls.add(url.href);
  }

  await Promise.all(
    [...urls].map(async (url) => {
      const response = await fetch(url, { cache: "reload" });
      if (response.ok) await cache.put(url, response);
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheInitialShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith(CACHE_PREFIX) && key !== APP_CACHE && key !== HEAVY_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(ROOT_URL.href, response.clone());
    return response;
  } catch {
    const cached = await cache.match(ROOT_URL.href);
    if (cached) return cached;
    throw new Error("CurveScan is not available offline yet.");
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!inAppScope(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }

  const isHeavyAsset = url.pathname.includes("/models/") || url.pathname.endsWith(".wasm");
  event.respondWith(cacheFirst(request, isHeavyAsset ? HEAVY_CACHE : APP_CACHE));
});
