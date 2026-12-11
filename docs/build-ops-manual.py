# -*- coding: utf-8 -*-
"""운영 매뉴얼 빌드: operations-manual.html(총서)의 플레이어 엔진 + ops-manual-content.js → ops-manual.html
   → artifacts/ops-manual/index.html 로 복사. 사용: python3 docs/build-ops-manual.py"""
import os, shutil
D = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(D, 'operations-manual.html'), encoding='utf-8').read().split('\n')
head = '\n'.join(src[0:305]).replace('<title>SMEAG 운용 총서</title>', '<title>SMEAG 운영 매뉴얼</title>')
mid = '\n'.join(src[330:335])
eng = '\n'.join(src[651:818])

def rep(s, a, b):
    assert a in s, a[:60]
    return s.replace(a, b, 1)

# --- 플레이어 HTML: 한/영 전환 버튼 + 스피드 빠른 선택 ---
head = rep(head, '<button id="lkEn" type="button" aria-pressed="false">English</button>\n    </div>',
           '<button id="lkEn" type="button" aria-pressed="false">English</button>\n    </div>\n'
           '    <button class="btn" id="lkToggle" type="button" title="L · 한/영">⇄ 한/영 <span class="kbd">L</span></button>')
head = rep(head, '<output id="speedO" class="mono"></output></label>',
           '<output id="speedO" class="mono"></output></label>\n'
           '    <div class="seg" role="group" aria-label="speed" id="spdSeg"><button type="button" data-s="0.85">0.85</button><button type="button" data-s="0.95">0.95</button><button type="button" data-s="1.05">1.05</button><button type="button" data-s="1.15">1.15</button></div>')
head = head.replace('</style>', '#lkToggle{font-weight:700}\n#spdSeg button{font-family:var(--f-mono);font-size:12px;padding:7px 9px}\n@media (max-width:640px){#spdSeg{display:none}}\n</style>', 1)

# --- 엔진: 메모 기능 제거, 언어 키 ---
eng = eng.replace('<button class="btn nbtn" type="button" data-note="${c.id}">✎ ${lang==="ko"?"메모·수정요청":"Memo · request"}</button>', '')
eng = eng.replace('document.querySelectorAll(".nbtn").forEach(b=>b.onclick=()=>NOTES.compose(b.dataset.note));', '')
eng = eng.replace(' if(typeof NOTES!=="undefined") NOTES.labels();', '').replace('"om-lang"', '"opm-lang"')
assert 'NOTES' not in eng

# --- 엔진: 한국어/영어 나레이터 스피드 따로 저장 ---
eng = rep(eng, 'const $=id=>document.getElementById(id);',
          'const $=id=>document.getElementById(id);\n'
          'const SPD={ko:0.95,en:0.95}; try{const v=JSON.parse(localStorage.getItem("opm-speed")||"{}"); ["ko","en"].forEach(k=>{if(v[k]>=0.7&&v[k]<=1.3) SPD[k]=v[k];});}catch(e){}\n'
          'function saveSpd(){ SPD[lang]=+$("speed").value; try{localStorage.setItem("opm-speed",JSON.stringify(SPD));}catch(e){} }\n'
          'function spdChips(){ document.querySelectorAll("#spdSeg button").forEach(b=>b.setAttribute("aria-pressed",Math.abs(+b.dataset.s-(+$("speed").value))<0.001)); }')
eng = rep(eng, '$("speedO").textContent=(+$("speed").value).toFixed(2)+"×";',
          '$("speedO").textContent=(+$("speed").value).toFixed(2)+"× "+(lang==="ko"?"KO":"EN"); spdChips();')
eng = rep(eng, '$("speed").oninput=()=>{outputs(); setRate();};', '$("speed").oninput=()=>{saveSpd(); outputs(); setRate();};')
eng = rep(eng, '$("preset").onclick=()=>{ $("pitch").value=0; $("speed").value=0.95; outputs(); setRate(); };',
          '$("preset").onclick=()=>{ $("pitch").value=0; $("speed").value=0.95; saveSpd(); outputs(); setRate(); };')
eng = rep(eng, 'stopAll(); lang=l;', 'stopAll(); lang=l; $("speed").value=SPD[l];')

# --- 재생시간: 음원은 afinfo 로 실측, 없는 장은 Hope 낭독 속도(글자/초)로 추정 ---
import json, re, subprocess
c_txt = open(os.path.join(D, 'ops-manual-content.js'), encoding='utf-8').read()
ids = re.findall(r'^\{id:"([a-z-]+)",', c_txt, re.M)
says = {L: re.findall(r'^ %s:\{h:"[^"]*",say:"([^"]*)"' % L, c_txt, re.M) for L in ('ko', 'en')}
assert len(says['ko']) == len(says['en']) == len(ids), (len(ids), len(says['ko']), len(says['en']))
AUD = os.path.join(D, '..', 'artifacts', 'ops-manual', 'audio')
def dur(f):
    try:
        o = subprocess.run(['afinfo', f], capture_output=True, text=True).stdout
        return float(re.search(r'estimated duration: ([\d.]+)', o).group(1))
    except Exception:
        return None
DUR = {}
for L in ('ko', 'en'):
    real = [dur(os.path.join(AUD, 'ch%02d_%s.mp3' % (i + 1, L))) if os.path.exists(os.path.join(AUD, 'ch%02d_%s.mp3' % (i + 1, L))) else None for i in range(len(ids))]
    pairs = [(len(says[L][i]), d) for i, d in enumerate(real) if d]
    rate = sum(a for a, _ in pairs) / sum(b for _, b in pairs)
    DUR[L] = [[round(d, 1), 0] if d else [round(len(says[L][i]) / rate, 1), 1] for i, d in enumerate(real)]
    print(L, '글자/초 %.2f' % rate, '총 %.0f초' % sum(x[0] for x in DUR[L]))
head = head.replace('<span class="prog mono" id="prog"></span>', '<span class="prog mono" id="prog"></span><span class="prog mono" id="tot"></span>', 1)
head = head.replace('</style>', '.dur{font-family:var(--f-mono);font-size:12px;color:var(--muted);white-space:nowrap}\n#tot{color:var(--fg)}\n</style>', 1)
eng = rep(eng, '<h2 id="h-${c.id}">${c[lang].h}</h2>', '<h2 id="h-${c.id}">${c[lang].h}</h2><span class="dur" data-i="${i}"></span>')
eng = rep(eng, '$("speedO").textContent=', 'showDur(); $("speedO").textContent=')
eng = rep(eng, 'const $=id=>document.getElementById(id);', 'const $=id=>document.getElementById(id);\n'
          'const DUR=' + json.dumps(DUR) + ';\n'
          'const fmt=s=>{s=Math.round(s); return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");};\n'
          'function showDur(){ const sp=+$("speed").value||1, d=DUR[lang]; const tot=d.reduce((a,x)=>a+x[0],0)/sp, est=d.some(x=>x[1]);\n'
          '  $("tot").textContent=(lang==="ko"?"총 ":"Total ")+(est?"≈":"")+fmt(tot)+(lang==="ko"?" ("+d.length+"장)":" ("+d.length+" ch.)");\n'
          '  $("tot").title=lang==="ko"?"현재 스피드 기준. ≈ 는 음원이 없는 장을 추정한 값":"At the current speed. ≈ includes estimates for chapters without a recording";\n'
          '  document.querySelectorAll(".dur").forEach(el=>{const x=d[+el.dataset.i]; if(x) el.textContent="⏱ "+(x[1]?"≈":"")+fmt(x[0]/sp);}); }')

# --- 프레젠테이션 레이아웃: 장 = 슬라이드 1장, 표지 + 하단 슬라이드 바, P 로 문서/슬라이드 전환 ---
PRES_CSS = r"""
/* presentation mode */
#strip{display:none}
body.pres{overflow:hidden;height:100dvh}
body.pres .frame{max-width:none;display:block}
body.pres .toc,body.pres .foot{display:none}
body.pres .wrap{height:calc(100dvh - var(--ph,64px) - 58px);padding:14px 0;overflow:hidden}
body.pres .hero{display:none}
body.pres.cover .hero{display:grid;align-content:center;height:100%;overflow:auto;max-width:1180px;margin:0 auto;padding:clamp(20px,4vw,56px);background:var(--surface);border-radius:18px;box-shadow:0 10px 40px rgb(0 0 0 / .08);animation:slin .35s ease}
body.pres.cover .hero h1{font-size:clamp(34px,6vw,64px)}
body.pres .ch{display:none}
body.pres .ch.on{display:grid;align-content:start;height:100%;overflow:auto;overscroll-behavior:contain;max-width:1180px;margin:0 auto;padding:clamp(18px,3.4vw,44px) clamp(16px,3.6vw,52px);background:var(--surface);border:0;border-radius:18px;box-shadow:0 10px 40px rgb(0 0 0 / .08);gap:20px;animation:slin .35s ease}
body.pres .ch.on .chead{border-bottom:2px solid var(--accent);padding-bottom:14px}
body.pres .ch.on .chead h2{font-size:clamp(24px,3.6vw,40px)}
body.pres .ch.on .cnum{font-size:clamp(15px,1.8vw,20px);padding:3px 10px}
body.pres .ch.on .say{font-size:clamp(15px,1.5vw,17px);max-width:none;background:var(--accent-soft);border-left-width:4px;border-radius:0 10px 10px 0;padding:12px 16px}
body.pres .ch.on p{max-width:none}
.cvhint{font-size:14px;color:var(--muted)}
body:not(.pres) .cvhint{display:none}
@keyframes slin{from{opacity:0;transform:translateX(18px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){body.pres .ch.on,body.pres.cover .hero{animation:none}}
body.pres #strip{display:flex;position:fixed;left:0;right:0;bottom:0;height:58px;z-index:7;align-items:center;gap:8px;background:var(--surface);border-top:1px solid var(--line);padding:0 max(12px,env(safe-area-inset-left,0px));padding-bottom:env(safe-area-inset-bottom,0px)}
#strip .dots{flex:1;display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;min-width:0;justify-content:center}
#strip .dots::-webkit-scrollbar{display:none}
#strip .dot{font-family:var(--f-mono);font-size:12px;min-width:30px;height:30px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--muted);cursor:pointer;flex:none}
#strip .dot.on{background:var(--accent);border-color:var(--accent);color:var(--surface);font-weight:700}
#strip .dot.seen{color:var(--fg);border-color:var(--accent)}
#strip .stitle{font-size:13px;color:var(--muted);max-width:28ch;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (max-width:760px){#strip .stitle{display:none} #strip .dot{min-width:24px;height:26px;font-size:11px}}
@media (max-width:640px){body.pres .ctl:has(#pitch),body.pres #spdSeg,body.pres details.adv{display:none}}
#modeBtn{font-weight:700}
body.pres .voice,body.pres details.adv{display:none}
@media (max-width:640px){body.pres #lkToggle{display:none}}
"""
head = head.replace('</style>', PRES_CSS + '</style>', 1)
head = rep(head, '<button class="btn" id="lkToggle"', '<button class="btn" id="modeBtn" type="button"></button>\n    <button class="btn" id="lkToggle"')
head = rep(head, '<div class="quick" id="quick"></div>', '<div class="quick" id="quick"></div>\n      <p class="cvhint" id="cvhint"></p>')
mid = mid.replace('<script>', '<nav id="strip" aria-label="slides"><button class="btn sq" id="sPrev" type="button" aria-label="previous">◀</button>'
                  '<span class="stitle" id="sTitle"></span><div class="dots" id="dots"></div>'
                  '<button class="btn sq" id="sNext" type="button" aria-label="next">▶</button>'
                  '<button class="btn sq" id="fsBtn" type="button" title="F">⛶</button></nav>\n<script>', 1)
assert 'id="strip"' in mid, mid
PRES_JS = r"""
let PRES=true; try{ if(localStorage.getItem("opm-mode")==="doc") PRES=false; }catch(e){}
const seen=new Set();
new ResizeObserver(()=>document.body.style.setProperty("--ph",document.querySelector(".player").offsetHeight+"px")).observe(document.querySelector(".player"));
function presUI(){
  document.body.classList.toggle("pres",PRES); document.body.classList.toggle("cover",PRES&&idx<0);
  $("modeBtn").innerHTML=(PRES?(lang==="ko"?"≣ 문서로 보기":"≣ Document"):(lang==="ko"?"▦ 슬라이드로 보기":"▦ Slides"))+' <span class="kbd">P</span>';
  $("cvhint").textContent=lang==="ko"?"→ 키·스와이프로 넘기고, Space 로 나레이션 재생 · F 전체화면 · P 문서 보기":"→ / swipe to advance · Space plays narration · F fullscreen · P document view";
  $("dots").innerHTML='<button class="dot'+(idx<0?" on":"")+'" type="button" data-i="-1" title="'+(lang==="ko"?"표지":"Cover")+'">◆</button>'+
    CH.map((c,i)=>'<button class="dot'+(i===idx?" on":seen.has(i)?" seen":"")+'" type="button" data-i="'+i+'" title="'+c[lang].h.replace(/"/g,"&quot;")+'">'+String(i+1).padStart(2,"0")+'</button>').join("");
  $("sTitle").textContent=idx<0?(lang==="ko"?"표지":"Cover"):String(idx+1).padStart(2,"0")+" · "+CH[idx][lang].h;
  const on=document.querySelector("#dots .dot.on"); if(on) on.scrollIntoView({block:"nearest",inline:"center"});
}
const _render=render; render=function(){ _render(); presUI(); };
const _mark=mark; mark=function(i,scroll){ _mark(i,PRES?false:scroll); if(i>=0) seen.add(i);
  if(PRES){ const el=document.querySelectorAll(".ch")[i]; if(el) el.scrollTop=0; } presUI(); };
function toCover(){ stopAll(); idx=-1; document.querySelectorAll(".ch").forEach(el=>el.classList.remove("on")); updateButtons(); presUI(); }
function jump(i){ if(i<0) return toCover(); if(playing){const c=chain; stopAll(); chain=c||true; speak(i);} else mark(i); }
function setMode(p){ PRES=p; try{localStorage.setItem("opm-mode",p?"pres":"doc");}catch(e){} presUI(); if(!p&&idx>=0) mark(idx); }
$("modeBtn").onclick=()=>setMode(!PRES);
$("sPrev").onclick=()=>{ if(idx<=0) toCover(); else go(-1); };
$("sNext").onclick=()=>go(1);
$("dots").onclick=e=>{ const b=e.target.closest(".dot"); if(b) jump(+b.dataset.i); };
$("quick").addEventListener("click",e=>{ const a=e.target.closest("a"); if(!a||!PRES) return; e.preventDefault(); jump(CH.findIndex(c=>"#"+c.id===a.getAttribute("href"))); });
function fs(){ try{ if(document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); }catch(e){} }
$("fsBtn").onclick=fs;
document.addEventListener("keydown",e=>{
  if(/input|select|textarea/i.test(e.target.tagName)||e.metaKey||e.ctrlKey||e.altKey) return;
  const k=e.key;
  if(k==="p"||k==="P"||k==="ㅔ"){ e.preventDefault(); setMode(!PRES); }
  else if(!PRES) return;
  else if(k==="f"||k==="F"||k==="ㄹ"){ e.preventDefault(); fs(); }
  else if(k==="PageDown"){ e.preventDefault(); go(1); }
  else if(k==="PageUp"){ e.preventDefault(); if(idx<=0) toCover(); else go(-1); }
  else if(k==="Home"){ e.preventDefault(); toCover(); }
  else if(k==="End"){ e.preventDefault(); jump(CH.length-1); }
},true);
let tx=null, ty=0;
$("chapters").parentElement.addEventListener("touchstart",e=>{ if(!PRES) return; tx=e.touches[0].clientX; ty=e.touches[0].clientY; },{passive:true});
$("chapters").parentElement.addEventListener("touchend",e=>{ if(!PRES||tx==null) return; const dx=e.changedTouches[0].clientX-tx, dy=e.changedTouches[0].clientY-ty; tx=null;
  if(Math.abs(dx)>60&&Math.abs(dx)>Math.abs(dy)*1.5){ if(dx<0) go(1); else if(idx<=0) toCover(); else go(-1); } },{passive:true});
"""
tail = ('$("speed").value=SPD[lang];\n'
        'document.querySelectorAll("#spdSeg button").forEach(b=>b.onclick=()=>{ $("speed").value=b.dataset.s; saveSpd(); outputs(); setRate(); });\n'
        '$("lkToggle").onclick=()=>setLang(lang==="ko"?"en":"ko");\n'
        + PRES_JS +
        'render();\n')
c = open(os.path.join(D, 'ops-manual-content.js'), encoding='utf-8').read().replace('" )."', '").')
out = head + '\n' + mid + '\n' + c + '\n' + eng + '\n' + tail + '</script>\n'
open(os.path.join(D, 'ops-manual.html'), 'w', encoding='utf-8').write(out)
shutil.copy(os.path.join(D, 'ops-manual.html'), os.path.join(D, '..', 'artifacts', 'ops-manual', 'index.html'))
print('built', len(out))
