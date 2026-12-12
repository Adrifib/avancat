const CACHE = "dema-millor-shell-v2";
const STATIC = new Set(["/manifest.webmanifest", "/icon-192.png", "/icon-512.png"]);
const ENTRY_ASSET = /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css)$/;
let shellUpdates = Promise.resolve();

function isPublic(response) {
  const control = response.headers.get("Cache-Control") || "";
  return response.ok && response.type === "basic" && !/\b(?:no-store|private)\b/i.test(control);
}

async function addPublicAsset(cache, path) {
  if (await cache.match(path)) return;
  const response = await fetch(path, { cache: "reload", redirect: "error", credentials: "omit" });
  if (!isPublic(response)) throw new Error("The shell asset is not cacheable.");
  await cache.put(path, response);
}

async function cacheShell(cache, response) {
  if (!isPublic(response) || !response.headers.get("Content-Type")?.includes("text/html")) return;
  const etag = response.headers.get("ETag");
  if (etag && (await cache.match("/"))?.headers.get("ETag") === etag) return;
  const html = await response.clone().text();
  const links = html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g);
  const assets = [...new Set(Array.from(links, match => match[1]).filter(path => ENTRY_ASSET.test(path)))];
  if (assets.length === 0) return;
  await Promise.all(assets.map(path => addPublicAsset(cache, path)));
  await cache.put("/", response);
  const current = new Set(assets);
  const obsolete = (await cache.keys()).filter(request => {
    const { pathname } = new URL(request.url);
    return ENTRY_ASSET.test(pathname) && !current.has(pathname);
  });
  await Promise.all(obsolete.map(request => cache.delete(request)));
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const shell = await fetch("/", { cache: "reload", redirect: "error", credentials: "omit" });
    await Promise.all([cacheShell(cache, shell), ...Array.from(STATIC, path => addPublicAsset(cache, path))]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const previous = (await caches.keys()).filter(name =>
      name !== CACHE && (name === "dema-shell-v1" || name.startsWith("dema-millor-shell-")),
    );
    await Promise.all(previous.map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function navigate(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    const copy = response.clone();
    shellUpdates = shellUpdates.then(() => cacheShell(cache, copy)).catch(() => {});
    await shellUpdates;
    return response;
  } catch {
    return (await cache.match("/")) || Response.error();
  }
}

self.addEventListener("fetch", event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.search) return;

  // Nothing outside this public allowlist, including /api/ and /export, is intercepted.
  if (request.mode === "navigate" && (url.pathname === "/" || url.pathname === "/index.html")) {
    event.respondWith(navigate(request));
  } else if (STATIC.has(url.pathname) || ENTRY_ASSET.test(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(request)) || fetch(request)));
  }
});
