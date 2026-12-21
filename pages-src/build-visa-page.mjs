// 비자 안내 인포그래픽(운영팀 전용) → deploy/api/_visa-page.js 로 묶는다. (2026-12-21)
// HTML 을 deploy/ 정적 경로에 두면 로그인 없이 열리므로, 원본은 여기(pages-src/)에 두고
// 서버 함수 /api/visa?op=page 가 권한 확인 후에만 내보낸다.  수정 후:  node pages-src/build-visa-page.mjs
import fs from "node:fs";
const here = new URL(".", import.meta.url);
const html = fs.readFileSync(new URL("visa-infographic.html", here), "utf8");
const out = new URL("../deploy/api/_visa-page.js", here);
fs.writeFileSync(out, "// 자동 생성 — 원본 pages-src/visa-infographic.html, 생성 pages-src/build-visa-page.mjs (직접 수정 금지)\nexport default " + JSON.stringify(html) + ";\n");
console.log("wrote", out.pathname, html.length, "chars");
