// Caches only the public shell. API calls, the session and exports always go to the network.
const VERSION = new URL(self.location.href).searchParams.get("v") || "1";
const CACHE = `dema-shell-${VERSION}`;
const BRAND = [
  "/manifest.webmanifest", "/icon-48.png", "/icon-192.png", "/icon-512.png", "/icon-maskable.png",
];
const SHELL = ["/", "/index.html", "/logo.png", ...BRAND, ...BRAND.map(path => path + "?v=cor1")];

const cacheable = (response) => response.ok && !/no-store/i.test(response.headers.get("Cache-Control") || "");

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  // Each deploy registers a new version: older shells and their hashed assets are dropped.
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith("dema-shell-") && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  // The professional web (/pro/) is a separate page: never answer it with the patient shell.
  if (url.pathname === "/pro" || url.pathname.startsWith("/pro/")) return;
  // Only serve the public URLs populated at install. Never persist arbitrary query strings
  // or let a direct visit to an icon replace the patient HTML fallback.
  if (url.pathname === "/logo.png" || BRAND.includes(url.pathname)) {
    if (SHELL.includes(url.pathname + url.search)) {
      event.respondWith(caches.open(CACHE).then(cache => cache.match(request))
        .then(hit => hit || fetch(request)));
    }
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then((response) => {
      if (cacheable(response)) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put("/index.html", copy));
      }
      return response;
    }).catch(() => caches.match("/index.html")));
    return;
  }
  if (url.pathname.startsWith("/assets/") || SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (cacheable(response)) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    })));
  }
});

// Notices (docs/notificacions.md). The push only says which one it is. The texts are fixed and stay generic on the
// lock screen: no names, no message content, nothing about health.
const NOTICES = {
  checkin: { body: "Tens un moment per al registre d’avui?", tag: "dema-registre" },
  message: { body: "Tens un missatge nou.", tag: "dema-missatge" },
  test: { body: "Prova correcta: els avisos arriben a aquest dispositiu.", tag: "dema-prova" },
};

function noticeOf(event) {
  try {
    const type = event.data?.json()?.type;
    return Object.hasOwn(NOTICES, type) ? NOTICES[type] : NOTICES.checkin;
  } catch {
    return NOTICES.checkin;
  }
}

// Every push must show something: browsers cancel the subscription of a page that stays silent.
self.addEventListener("push", (event) => {
  const { body, tag } = noticeOf(event);
  event.waitUntil(self.registration.showNotification("Demà, millor", {
    body,
    tag,
    renotify: true,
    lang: "ca",
    icon: "/icon-192.png",
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // A message leads to the list of professionals, never to a chat: the app itself checks the session and shows what it may.
  event.waitUntil(openApp(event.notification.tag === NOTICES.message.tag ? "contacte" : "avui"));
});

// Only windows of the patient app count: /pro/ shares the origin and must not be taken over.
async function openApp(to) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = windows.find((client) => ["/", "/index.html"].includes(new URL(client.url).pathname));
  if (!open) return self.clients.openWindow(`/#/${to}`);
  await open.focus().catch(() => undefined);
  // A page that is still loading, signed out or from an older build cannot answer: load the address instead.
  const answered = await new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => resolve(true);
    setTimeout(resolve, 1000, false);
    // `to` was added later (docs/notificacions.md): a build that does not read it answers too, and opens Avui.
    open.postMessage({ type: "dema:open-today", to }, [port2]);
  });
  if (!answered) await open.navigate(`/?avis#/${to}`).catch(() => undefined);
}

// The browser replaced the subscription on its own. The server only accepts it in place of that same one.
self.addEventListener("pushsubscriptionchange", (event) => {
  const options = event.oldSubscription?.options;
  if (!options) return;
  event.waitUntil((async () => {
    const next = event.newSubscription ?? await self.registration.pushManager.subscribe(options);
    const { endpoint, keys } = next.toJSON();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(event.oldSubscription.endpoint));
    const previous = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const response = await fetch("/api/v1/reminders/subscription", {
      method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint, keys, previous }),
    });
    // A 409 may mean that Perfil already saved this very renewal: the app settles it when it opens.
    if ([401, 403].includes(response.status)) await next.unsubscribe();
  })());
});

// ---------- Widget de Windows (panell de Widgets): el pop amb la ratxa ----------
// Només Windows admet widgets de PWA (camp "widgets" del manifest + Adaptive Cards).
// Les dades es llegeixen de l'API amb la sessió (cookie) de l'usuari; mai es desen a la memòria cau.
const WIDGET_TAG = "ratxa-pop";
const localDay = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const absolute = (path) => new URL(path, self.location.origin).href;

async function widgetData() {
  try {
    const response = await fetch("/api/v1/daily", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    const journal = await response.json();
    const streak = journal.streak?.current ?? 0;
    const done = (journal.entries || []).some((entry) => entry.date === localDay() && entry.complete);
    // Mateixa regla que l'app: 0 → trist; registre d'avui fet → feliç; si no → normal.
    const mood = streak <= 0 ? "sad" : done ? "happy" : "normal";
    const place = { normal: ["Right", "Center"], happy: ["Center", "Bottom"], sad: ["Left", "Center"] }[mood];
    const caption = { normal: "Fes el registre d’avui", happy: "Registre fet! El pop està content", sad: "El pop et troba a faltar" }[mood];
    return { background: absolute(`/widgets/${mood}.jpg`), streakText: `🔥 ${streak}`, caption, align: place[0], valign: place[1] };
  } catch {
    return { background: absolute("/widgets/normal.jpg"), streakText: "🔥", caption: "Obre l’app per veure la teva ratxa", align: "Right", valign: "Center" };
  }
}

async function renderWidget(widget) {
  const template = await (await fetch(widget.definition.msAcTemplate)).text();
  const data = JSON.stringify(await widgetData());
  await self.widgets.updateByInstanceId(widget.instanceId, { template, data });
}

async function renderAllWidgets() {
  if (!self.widgets) return;
  const widget = await self.widgets.getByTag(WIDGET_TAG);
  if (widget) await Promise.all(widget.instances.map((instance) => renderWidget({ ...widget, instanceId: instance.id })));
}

self.addEventListener("widgetinstall", (event) => {
  event.waitUntil((async () => {
    await renderWidget(event.widget);
    const interval = (event.widget.definition.update || 1800) * 1000;
    if (self.registration.periodicSync) await self.registration.periodicSync.register(WIDGET_TAG, { minInterval: interval }).catch(() => undefined);
  })());
});
self.addEventListener("widgetresume", (event) => event.waitUntil(renderWidget(event.widget)));
self.addEventListener("widgetuninstall", (event) => {
  event.waitUntil((async () => {
    if (event.widget.instances.length <= 1 && self.registration.periodicSync) await self.registration.periodicSync.unregister(WIDGET_TAG).catch(() => undefined);
  })());
});
self.addEventListener("widgetclick", (event) => {
  if (event.action === "open") event.waitUntil(self.clients.openWindow("/"));
});
self.addEventListener("periodicsync", (event) => {
  if (event.tag === WIDGET_TAG) event.waitUntil(renderAllWidgets());
});
// L'app avisa quan es desa el registre o canvia la ratxa.
self.addEventListener("message", (event) => {
  if (event.data?.type === "widgets:refresh") event.waitUntil(renderAllWidgets());
});
