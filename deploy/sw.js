// ============================================================================
// SMEAG 신전산 — 오프라인 서비스워커 (인터넷이 끊겨도 화면·조회·저장이 동작)
// ----------------------------------------------------------------------------
// ① 화면(HTML/정적)      : 네트워크 우선 → 실패 시 캐시 (온라인이면 항상 최신)
// ② 조회 GET /api/*       : 네트워크 우선 → 성공 응답을 캐시에 보관 → 오프라인이면 마지막 값
// ③ 저장 POST /api/edit|moves|blocks :
//      네트워크 실패 + 멱등키(idem) 있음 → IndexedDB 대기열에 넣고 {ok:true,queued:true} 응답
//      연결 복구 시 순서대로 재전송. 서버가 같은 idem 은 최초 결과만 재생 → 중복 저장 없음.
//      멱등키 없는 요청(확정·취소 등)·방막기 해제(비번 재확인)·인증은 대기열 금지 → 오프라인 안내.
// ④ 인보이스 발행(Supabase RPC, 타 출처)은 건드리지 않음 — 화면에서 오프라인 시 차단.
// ============================================================================
const VER = "sme-offline-v1";
const SHELL = "sme-shell-" + VER;
const DATA = "sme-data-" + VER;
const SHELL_URLS = ["/", "/m/", "/room-move-infographic.html", "/offline.js", "/manifest.webmanifest", "/icon.svg"];
const QUEUE_PATHS = ["/api/edit", "/api/moves", "/api/blocks"];
const NO_CACHE_GET = ["/api/auth"];          // 세션 판정은 캐시하지 않음(오프라인이면 그대로 실패)

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) =>
    Promise.all(SHELL_URLS.map((u) => c.add(new Request(u, { cache: "reload" })).catch(() => null)))
  ).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("sme-") && k !== SHELL && k !== DATA).map((k) => caches.delete(k)));
    await self.clients.claim();
    flushQueue();
  })());
});

// 연결은 됐지만 인터넷이 안 되는 경우(공유기만 살아있음) 무한 대기 방지
function fetchT(req, ms) {
  return new Promise((ok, no) => {
    const t = setTimeout(() => no(new TypeError("timeout")), ms);
    fetch(req).then((r) => { clearTimeout(t); ok(r); }, (e) => { clearTimeout(t); no(e); });
  });
}

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "X-SME-Offline": "1" }, extra),
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;              // 타 출처(Supabase 등)는 손대지 않음
  if (req.method === "GET") {
    if (NO_CACHE_GET.some((p) => url.pathname.startsWith(p))) return;
    if (url.pathname.startsWith("/api/")) return e.respondWith(apiGet(req));
    return e.respondWith(shellGet(req));
  }
  if (req.method === "POST" && QUEUE_PATHS.includes(url.pathname)) return e.respondWith(apiPost(req));
});

async function shellGet(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetchT(req, 8000);
    if (res.ok && res.type === "basic") cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === "navigate") {
      const p = new URL(req.url).pathname;
      const fb = await cache.match(p.startsWith("/m") ? "/m/" : "/");
      if (fb) return fb;
    }
    return new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

// 캐시 키: ETag 헤더와 무관하게 URL 기준. 오프라인 응답에는 X-SME-Offline + 저장시각을 붙인다.
async function apiGet(req) {
  const cache = await caches.open(DATA);
  const key = new Request(req.url);
  try {
    const res = await fetchT(req, 25000);
    if (res.status === 200) {
      const copy = res.clone();
      const h = new Headers(copy.headers); h.set("X-SME-Cached-At", String(Date.now()));
      h.delete("ETag");                                           // 오프라인 재생 시 304 꼬임 방지
      cache.put(key, new Response(await copy.blob(), { status: 200, headers: h }));
    }
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (hit) {
      const h = new Headers(hit.headers); h.set("X-SME-Offline", "1");
      notify({ type: "offline-read", at: Number(h.get("X-SME-Cached-At")) || 0 });
      return new Response(await hit.blob(), { status: 200, headers: h });
    }
    return json({ ok: false, offline: true, error: "offline",
      message: "오프라인 — 이 화면은 아직 저장된 자료가 없습니다. (Offline — no saved data for this view yet.)" }, 503);
  }
}

async function apiPost(req) {
  const body = await req.clone().text();
  try {
    return await fetchT(req, 20000);   // 시간초과로 대기열에 들어가도 idem 덕분에 재전송은 안전
  } catch (err) {
    let b = null; try { b = JSON.parse(body); } catch (_) {}
    const path = new URL(req.url).pathname;
    const queueable = b && b.idem && !(path === "/api/blocks" && b.op === "release");
    if (!queueable) {
      return json({ ok: false, offline: true, error: "offline",
        message: "오프라인 — 이 작업은 인터넷 연결 후 다시 해 주세요. (Offline — please retry this action when back online.)" }, 503);
    }
    const headers = {};
    req.headers.forEach((v, k) => { if (/^(content-type|x-sme-)/i.test(k)) headers[k] = v; });
    await qAdd({ url: req.url, path, body, headers, idem: String(b.idem), op: b.op || "", at: Date.now(), tries: 0 });
    notify({ type: "queued", count: await qCount() });
    try { await self.registration.sync.register("sme-flush"); } catch (_) {}
    return json({ ok: true, queued: true, offline: true, idem: b.idem,
      message: "오프라인 저장 — 연결되면 자동 전송됩니다. (Saved offline — will sync when online.)" }, 202);
  }
}

// ---------------------------------------------------------------- 대기열(IndexedDB)
function db() {
  return new Promise((ok, no) => {
    const r = indexedDB.open("sme-offline", 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("q")) d.createObjectStore("q", { keyPath: "id", autoIncrement: true });
      if (!d.objectStoreNames.contains("failed")) d.createObjectStore("failed", { keyPath: "id", autoIncrement: true });
    };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const out = fn(s); t.oncomplete = () => ok(out && out.result !== undefined ? out.result : out); t.onerror = () => no(t.error);
  });
}
const qAdd = (item) => tx("q", "readwrite", (s) => s.add(item));
const qAll = () => tx("q", "readonly", (s) => s.getAll());
const qDel = (id) => tx("q", "readwrite", (s) => s.delete(id));
const qPut = (item) => tx("q", "readwrite", (s) => s.put(item));
const qCount = () => tx("q", "readonly", (s) => s.count());
const fAdd = (item) => tx("failed", "readwrite", (s) => s.add(item));
const fAll = () => tx("failed", "readonly", (s) => s.getAll());
const fClear = () => tx("failed", "readwrite", (s) => s.clear());

let flushing = null;
function flushQueue() {
  if (!flushing) flushing = doFlush().finally(() => { flushing = null; });
  return flushing;
}
async function doFlush() {
  const items = (await qAll()).sort((a, b) => a.id - b.id);   // 입력 순서대로 재전송
  let sent = 0, failed = 0;
  for (const it of items) {
    let res;
    try {
      res = await fetch(it.url, { method: "POST", credentials: "same-origin", headers: it.headers, body: it.body });
    } catch (err) { break; }                                     // 아직 오프라인 → 다음 기회
    let j = null; try { j = await res.clone().json(); } catch (_) {}
    if (res.ok && j && j.ok !== false) { await qDel(it.id); sent++; continue; }
    if (res.status >= 500 && res.status !== 501 && it.tries < 5) { it.tries++; await qPut(it); break; }
    // 4xx·검증 실패·충돌 → 실패함으로 옮기고 사용자에게 알림(자동 재시도 금지)
    await qDel(it.id);
    await fAdd(Object.assign({}, it, { status: res.status, message: (j && (j.message || j.error)) || ("HTTP " + res.status), failedAt: Date.now() }));
    failed++;
  }
  notify({ type: "flushed", sent, failed, count: await qCount() });
}

self.addEventListener("sync", (e) => { if (e.tag === "sme-flush") e.waitUntil(flushQueue()); });

self.addEventListener("message", (e) => {
  const m = e.data || {};
  const reply = (x) => { if (e.ports && e.ports[0]) e.ports[0].postMessage(x); };
  if (m.type === "flush") e.waitUntil(flushQueue().then(async () => reply({ count: await qCount() })));
  else if (m.type === "status") e.waitUntil((async () => reply({ count: await qCount(), failed: await fAll(), pending: await qAll() }))());
  else if (m.type === "clear-failed") e.waitUntil(fClear().then(() => reply({ ok: true })));
  else if (m.type === "wipe") e.waitUntil(wipe(!!m.queue).then(reply, (err) => reply({ ok: false, error: String(err) })));
});

// ---------------------------------------------------------------- 로그아웃/세션만료 시 개인정보 삭제
// 공용 PC 대비: 조회 응답 캐시(학생 개인정보)는 항상 삭제. queue=true(로그아웃)면 대기열·실패함
// (저장 요청 본문 = 개인정보 포함)도 비운다. 화면(셸) 캐시는 공개 정적 파일이라 오프라인용으로 유지.
async function wipe(queue) {
  const keys = await caches.keys();
  const gone = keys.filter((k) => k.startsWith("sme-data-"));
  await Promise.all(gone.map((k) => caches.delete(k)));
  let dropped = 0;
  if (queue) {
    dropped = await qCount();
    await tx("q", "readwrite", (s) => s.clear());
    await fClear();
  }
  return { ok: true, caches: gone.length, dropped };
}

async function notify(msg) {
  const cs = await self.clients.matchAll({ includeUncontrolled: true });
  cs.forEach((c) => c.postMessage(Object.assign({ src: "sme-sw" }, msg)));
}
