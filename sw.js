// オフラインでも開けるようにするための service worker
// - アプリのファイル：通信できるときは常に最新を取りに行き、保存し直す。通信できないときだけ保存分を使う
//   （なので、更新をマージすれば次に開いたときに新しい版になる）
// - Firebase の SDK：版が固定なので、保存分を優先する
// - データ（Firestore）の通信には関わらない（オフライン時は Firestore 自身の保存分で表示される）
const CACHE = "warikan-app";
const SDK = "https://www.gstatic.com/firebasejs/13.4.0/"; // store.js の SDK と同じ版にする
const APP_FILES = [
  "./", "style.css", "firebase-config.js", "calc.js", "store.js", "app.js",
  "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
];
const SDK_FILES = ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js"].map((f) => SDK + f);
const TIMEOUT_MS = 5000; // 電波が弱くて応答がないときは、保存分で開く

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(APP_FILES.map((f) => new Request(f, { cache: "reload" })));
    // SDK は取れなくてもインストールは続ける（あとで読み込んだときに保存される）
    await Promise.all(SDK_FILES.map((u) => cache.add(new Request(u, { mode: "cors" })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) event.respondWith(networkFirst(req));
  else if (req.url.startsWith(SDK)) event.respondWith(cacheFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  // ページ本体は「./」として保存する（#room=... や ?... が違っても同じもの）
  const key = req.mode === "navigate" ? new URL("./", self.registration.scope).href : req;
  const cached = await cache.match(key, { ignoreSearch: true });
  const fromNetwork = fetch(req, { cache: "no-cache" }).then((res) => {
    if (res.ok) cache.put(key, res.clone());
    return res;
  });
  if (!cached) return fromNetwork;
  fromNetwork.catch(() => {}); // 保存分で返したあとに通信が失敗しても問題ない
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS));
  try {
    return (await Promise.race([fromNetwork, timeout])) || cached;
  } catch (e) {
    return cached;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}
