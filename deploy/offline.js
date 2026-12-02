/* SMEAG 신전산 — 오프라인 모드 클라이언트 (서비스워커 등록 + 상태 배지 + 자동 동기화)
 * 배지: 온라인/오프라인, 전송 대기 N건, 실패 N건. 클릭하면 상세.
 * 언어: localStorage 'smeag-lang' (기본 en) */
(function () {
  if (!("serviceWorker" in navigator)) return;
  var L = function (ko, en) { try { return (localStorage.getItem("smeag-lang") || "en") === "ko" ? ko : en; } catch (e) { return en; } };
  var st = { count: 0, failed: [], pending: [], readAt: 0 };
  var badge;

  function ask(type, extra, ms) {
    return new Promise(function (ok) {
      var c = navigator.serviceWorker.controller; if (!c) return ok(null);
      var ch = new MessageChannel(); ch.port1.onmessage = function (e) { ok(e.data); };
      c.postMessage(Object.assign({ type: type }, extra || {}), [ch.port2]);
      setTimeout(function () { ok(null); }, ms || 4000);
    });
  }
  function refresh() { return ask("status").then(function (r) { if (r) { st.count = r.count; st.failed = r.failed || []; st.pending = r.pending || []; } paint(); }); }
  function flush() { if (navigator.onLine) ask("flush").then(refresh); }

  // 개인정보 삭제: 조회 캐시(항상) + queue=true 면 대기열·실패함. 서비스워커가 응답 못 하면
  // 페이지에서 직접 Cache Storage 를 지운다(대기열 DB 는 SW 가 열고 있어 SW 경유만).
  function wipe(queue) {
    return ask("wipe", { queue: !!queue }, 8000).then(function (r) {
      if (r && r.ok) return r;
      if (!window.caches) return r;
      return caches.keys().then(function (ks) {
        return Promise.all(ks.filter(function (k) { return k.indexOf("sme-data-") === 0; }).map(function (k) { return caches.delete(k); }));
      }).then(function () { return r || { ok: true, fallback: true }; });
    }).then(function (r) { refresh(); return r; });
  }
  // 로그아웃 직전 호출 → Promise<boolean>(false = 사용자가 취소, 로그아웃 중단).
  // 세션이 살아있는 동안 미전송 저장을 먼저 보내고, 그래도 남으면 삭제 여부를 묻는다.
  function beforeLogout() {
    var go = navigator.onLine ? ask("flush", null, 15000) : Promise.resolve(null);
    return go.then(refresh).then(function () {
      var n = st.count || 0, f = (st.failed || []).length;
      if (n || f) {
        var msg = L("전송되지 않은 오프라인 저장 " + n + "건" + (f ? ", 실패 " + f + "건" : "") + "이 있습니다.\n"
            + "로그아웃하면 이 PC에서 삭제되어 서버에 반영되지 않습니다.\n\n그래도 로그아웃할까요?",
          n + " unsent offline save(s)" + (f ? " and " + f + " failed" : "") + " remain.\n"
            + "Logging out deletes them from this PC and they will NOT reach the server.\n\nLog out anyway?");
        if (!confirm(msg)) return false;
      }
      return wipe(true).then(function () { return true; });
    });
  }

  function paint() {
    if (!badge) {
      badge = document.createElement("div");
      badge.id = "smeOffline";
      badge.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483000;font:600 12px/1.2 system-ui,sans-serif;" +
        "padding:7px 11px;border-radius:999px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.18);display:none";
      badge.onclick = detail;
      (document.body || document.documentElement).appendChild(badge);
    }
    var off = !navigator.onLine, nf = st.failed.length;
    var parts = [];
    if (off) parts.push(L("● 오프라인 모드", "● Offline mode"));
    if (st.count) parts.push(L("전송 대기 " + st.count + "건", st.count + " pending sync"));
    if (nf) parts.push(L("실패 " + nf + "건", nf + " failed"));
    if (!parts.length) { badge.style.display = "none"; return; }
    badge.textContent = parts.join(" · ");
    badge.style.display = "block";
    badge.style.background = nf ? "#b91c1c" : off ? "#92400e" : "#0f766e";
    badge.style.color = "#fff";
  }

  function fmt(t) { try { return new Date(t).toLocaleString(); } catch (e) { return ""; } }
  function detail() {
    refresh().then(function () {
      var lines = [];
      lines.push(navigator.onLine ? L("온라인", "Online") : L("오프라인 — 마지막으로 받은 자료를 보여주고, 저장은 대기열에 보관합니다.", "Offline — showing last saved data; saves are queued."));
      if (st.readAt) lines.push(L("표시 자료 기준시각: ", "Data as of: ") + fmt(st.readAt));
      if (st.pending.length) {
        lines.push("", L("전송 대기:", "Pending:"));
        st.pending.forEach(function (p) { lines.push(" - " + p.path + " " + (p.op || "") + " (" + fmt(p.at) + ")"); });
      }
      if (st.failed.length) {
        lines.push("", L("전송 실패(서버가 거절 — 다시 입력 필요):", "Failed (rejected by server — please re-enter):"));
        st.failed.forEach(function (f) { lines.push(" - " + f.path + " " + (f.op || "") + " (" + fmt(f.at) + "): " + f.message); });
        lines.push("", L("확인을 누르면 실패 목록을 지웁니다.", "Press OK to clear the failed list."));
        if (confirm(lines.join("\n"))) ask("clear-failed").then(refresh);
        return;
      }
      if (navigator.onLine && st.count) flush();
      alert(lines.join("\n"));
    });
  }

  navigator.serviceWorker.addEventListener("message", function (e) {
    var m = e.data || {}; if (m.src !== "sme-sw") return;
    if (m.type === "offline-read" && m.at) st.readAt = m.at;
    if (typeof m.count === "number") st.count = m.count;
    if (m.type === "flushed") {
      refresh();
      if (m.sent && typeof window.toast === "function")
        window.toast(L("동기화 완료", "Synced"), L("오프라인 저장 " + m.sent + "건 전송됨", m.sent + " offline save(s) sent"), true);
      if (m.failed && typeof window.toast === "function")
        window.toast(L("동기화 실패", "Sync failed"), L(m.failed + "건이 서버에서 거절됨 — 좌측 하단 배지 확인", m.failed + " rejected — see badge (bottom-left)"), false);
    } else paint();
  });
  window.addEventListener("online", function () { st.readAt = 0; paint(); flush(); });
  window.addEventListener("offline", paint);
  window.SME_OFFLINE = { status: refresh, flush: flush, wipe: wipe, beforeLogout: beforeLogout };

  navigator.serviceWorker.register("/sw.js", { scope: "/" }).then(function () {
    navigator.serviceWorker.ready.then(function () { refresh(); flush(); });
  }).catch(function () {});
  setInterval(flush, 60000);                         // 안전망: 1분마다 대기열 전송 시도
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", paint); else paint();
})();
