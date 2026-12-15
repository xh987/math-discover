import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT, requireChrome, isDir, skip } from "./_env.mjs";

/*
 * strict3 · A 类（11–25 站，104 关）只读严格验收器
 * - 只读 frozen/ 冻结副本，绝不修改站点 HTML/CSS/JS 或进度数据
 * - 375x667 @2，DPR2，mobile，CDP Input.dispatchTouchEvent 真实触摸
 * - 每关：进入锁定 / 初始值 vs 目标 / 步骤数 / 实际动作数 / 热区尺寸 /
 *         边缘 2px 实拖 / 错拖不写进度 / 达标解锁 / 完成弹层 / 再来一次 /
 *         真刷新持久化 / 横向溢出 / console / 文本截断与重叠 / 反馈遮挡 /
 *         SVG bbox（NaN/零尺寸/越界）
 * 用法:
 *   node strict3-a.mjs --stations=11 --port=9960
 *   node strict3-a.mjs --stations=11,12,...,25 --port=9960
 *   node strict3-a.mjs --mode=report
 */
const FROZEN = path.join(ROOT, "chrome-verify/acceptance-11-34/frozen");
/* 冻结副本是严格验收的固定输入，仓库里可能不存在（.gitignore 排除了它）：
   缺失时明确 SKIP 并说明原因，绝不产出 PASS 结论。 */
if(!isDir(FROZEN)) skip("严格验收需要冻结副本目录 chrome-verify/acceptance-11-34/frozen/，当前仓库缺失",
  "该目录被 .gitignore 排除（chrome-verify/acceptance-11-34/frozen/）。\n" +
  "它应包含 11–34 站 HTML 的冻结副本，SHA256 见 chrome-verify/acceptance-11-34/frozen-manifest.json。\n" +
  "从保留过该目录的机器/分支复制回来后再跑本脚本。");
const MANIFEST_PATH = path.join(ROOT, "chrome-verify/acceptance-11-34/frozen-manifest.json");
const MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
const fileOf = no => MANIFEST.files.find(f => f.station === no);

const argOpt = (name, def) => { const h = process.argv.find(a => a.startsWith(`--${name}=`)); return h ? h.split("=").slice(1).join("=") : def; };
const MODE = argOpt("mode", "verify");
const STATIONS = argOpt("stations", "11,12,13,14,15,16,17,18,19,20,21,22,23,24,25").split(",").filter(Boolean).map(s => s.padStart(2, "0"));
const PORT = +argOpt("port", "9960");
const OUT = path.resolve(ROOT, argOpt("out", "chrome-verify/strict3/a"));
const SCREENS = path.join(OUT, "screens");
const STATIONS_DIR = path.join(OUT, "stations");
const PROFILE = path.resolve(ROOT, argOpt("profile", `chrome-verify/.strict3a-${PORT}-${Date.now()}`));
fs.mkdirSync(SCREENS, { recursive: true });
fs.mkdirSync(STATIONS_DIR, { recursive: true });
const rel = p => path.relative(ROOT, p);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- CDP ---------------- */
const chrome = spawn(requireChrome(), [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  "--no-sandbox", "--no-first-run", "--no-default-browser-check",
  "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars",
  "--allow-file-access-from-files", "about:blank"
], { stdio: "ignore" });

async function http(u) { for (let i = 0; i < 100; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.handlers = new Map();
    this.events = [];
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res; this.ws.onerror = rej;
      this.ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) {
          const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id);
          m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
        } else if (m.method) {
          this.events.push(m);
          const hs = this.handlers.get(m.method); if (hs) hs.forEach(h => h(m.params));
        }
      };
    });
  }
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
  async send(method, params = {}, timeout = 20000) {
    await this.ready; const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("Timeout " + method)); } }, timeout);
    });
  }
}
let cdp;
let evSeq = 0;
const consoleAll = []; // {seq, kind, level, text}
function resetStationConsole() { consoleAll.length = 0; }

async function evaluate(expression, awaitPromise = false) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
  if (res.exceptionDetails) return { __error: (res.exceptionDetails.exception && res.exceptionDetails.exception.description) || JSON.stringify(res.exceptionDetails).slice(0, 400) };
  return res.result.value;
}
async function waitLoad() {
  for (let i = 0; i < 120; i++) { try { if (await evaluate("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(450);
}
async function shot(name) {
  const abs = path.join(SCREENS, name + ".png");
  try {
    const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(abs, Buffer.from(r.data, "base64"));
    return rel(abs);
  } catch { return null; }
}
/* ---------------- 触摸 ---------------- */
async function tSend(type, pts) { try { await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts }); return true; } catch { return false; } }
async function clearTouch() { try { await tSend("touchEnd", []); } catch {} }
async function touchTap(x, y) {
  await clearTouch();
  await tSend("touchStart", [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }]);
  await sleep(45);
  await tSend("touchEnd", []);
  await sleep(200);
}
async function touchDrag(from, to, steps = 16, stepMs = 14, settle = 280) {
  await clearTouch();
  if (!await tSend("touchStart", [{ x: from.x, y: from.y, id: 1, radiusX: 7, radiusY: 7, force: 1 }])) return false;
  await sleep(30);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t * t * (3 - 2 * t);
    await tSend("touchMove", [{ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, id: 1, radiusX: 7, radiusY: 7, force: 1 }]);
    await sleep(stepMs);
  }
  await sleep(40); await tSend("touchEnd", []); await sleep(settle);
  return true;
}
async function rectOfSel(sel) {
  return await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; el.scrollIntoView({block:'center',inline:'center'}); const b=el.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2,left:b.left,top:b.top,width:b.width,height:b.height}; })()`);
}
async function tapSel(sel, settle = 300) {
  const r = await rectOfSel(sel);
  if (!r || r.__error) return false;
  await touchTap(r.x, r.y); await sleep(settle); return true;
}

/* ---------------- 页面取数 ---------------- */
function snapExpr() {
  return `(() => {
    const q = s => document.querySelector(s);
    const vis = el => { if(!el) return false; const cs=getComputedStyle(el); return cs.display!=='none' && cs.visibility!=='hidden' && +cs.opacity!==0; };
    const rect = el => { if(!el) return null; const b=el.getBoundingClientRect(); return {top:+b.top.toFixed(1),left:+b.left.toFixed(1),right:+b.right.toFixed(1),bottom:+b.bottom.toFixed(1),width:+b.width.toFixed(1),height:+b.height.toFixed(1)}; };
    const cls = el => String(el.className && el.className.baseVal != null ? el.className.baseVal : el.className);
    const btn=q('#mainBtn'), fb=q('#feedback'), stage=q('.stage'), ab=q('.actionbar'), sc=q('.level-scroll'), app=q('#app');
    const pills=[...document.querySelectorAll('.step-pill')].map(p=>({text:(p.textContent||'').trim().slice(0,40),cls:cls(p)}));
    const stageTexts=[];
    if(stage){ for(const el of stage.querySelectorAll('*')){ if(el.children.length) continue; if(!vis(el)) continue; const t=(el.textContent||'').trim(); if(!t) continue; const b=el.getBoundingClientRect(); if(b.width<1||b.height<1) continue; stageTexts.push(t.slice(0,40)); if(stageTexts.length>=40) break; } }
    const readout=(stage?stage.innerText:'').trim().slice(0,600);
    const nums=(readout.match(/-?\\d+(?:\\.\\d+)?/g)||[]).slice(0,40);
    const choices=[...document.querySelectorAll('input,select,textarea,[contenteditable="true"],[role="radio"],[role="checkbox"]')]
      .filter(el=>!(el.tagName==='INPUT' && el.type==='range'))
      .map(el=>({tag:el.tagName,type:el.type||'',id:el.id||'',cls:cls(el)}));
    const sliders=[...document.querySelectorAll('input[type="range"]')].map(el=>({id:el.id||'',min:el.min,max:el.max,value:el.value,step:el.step,rect:rect(el)}));
    // text clip
    const clips=[], svgTexts=[], leafTexts=[];
    for(const el of document.querySelectorAll('#app *')){
      if(el.children.length) continue;
      if(!vis(el)) continue;
      const t=(el.textContent||'').trim(); if(!t) continue;
      const b=el.getBoundingClientRect(); if(b.width<1||b.height<1) continue;
      const tag=el.tagName.toLowerCase();
      const isSvg = tag==='text' || tag==='tspan';
      const cs=getComputedStyle(el);
      const sw=el.scrollWidth, cw=el.clientWidth, sh=el.scrollHeight, ch=el.clientHeight;
      let type=null, detail=null;
      if(cw>0 && sw>cw+2){ type='x'; detail={sw,cw,overflowX:cs.overflowX,textOverflow:cs.textOverflow,whiteSpace:cs.whiteSpace}; }
      else if(ch>0 && sh>ch+2 && cs.overflowY==='hidden'){ type='y'; detail={sh,ch,overflowY:cs.overflowY}; }
      if(type){
        const rec={tag,cls:cls(el).slice(0,40),text:t.slice(0,50),type,detail,rect:rect(el)};
        if(isSvg) svgTexts.push(rec); else clips.push(rec);
      }
      if(!isSvg && t.length>0){
        const disp=cs.display;
        const blockish = disp==='block'||disp==='flex'||disp==='grid'||disp==='list-item'||cs.position==='absolute'||cs.position==='fixed';
        if(blockish && b.bottom>=-1 && b.top<=668 && b.right>=-1 && b.left<=376) leafTexts.push({el,txt:t.slice(0,50),b});
      }
    }
    const overlaps=[];
    for(let i=0;i<leafTexts.length;i++){
      for(let j=i+1;j<leafTexts.length;j++){
        const A=leafTexts[i], B=leafTexts[j];
        if(A.el.contains(B.el)||B.el.contains(A.el)) continue;
        if(A.txt===B.txt) continue;
        const x=Math.max(0, Math.min(A.b.right,B.b.right)-Math.max(A.b.left,B.b.left));
        const y=Math.max(0, Math.min(A.b.bottom,B.b.bottom)-Math.max(A.b.top,B.b.top));
        if(x<2||y<2) continue;
        const inter=x*y, minArea=Math.min(A.b.width*A.b.height, B.b.width*B.b.height);
        if(inter>0.25*minArea){
          overlaps.push({a:A.txt.slice(0,30),b:B.txt.slice(0,30),ratio:+(inter/minArea).toFixed(2),rectA:rect(A.el),rectB:rect(B.el)});
        }
      }
    }
    const fbR=rect(fb), abR=rect(ab), scR=rect(sc);
    let visibleRatio=null;
    if(fbR && scR){
      const x=Math.max(0, Math.min(fbR.right,scR.right)-Math.max(fbR.left,scR.left));
      const y=Math.max(0, Math.min(fbR.bottom,scR.bottom)-Math.max(fbR.top,scR.top));
      const inter=x*y, area=Math.max(1,fbR.width*fbR.height);
      visibleRatio=+(inter/area).toFixed(3);
    }
    const scroller=document.scrollingElement;
    let maxRight=0, maxRightEl='';
    for(const el of document.querySelectorAll('#app *')){
      if(!vis(el)) continue;
      const b=el.getBoundingClientRect();
      if(b.width<1||b.height<1) continue;
      if(b.bottom<0||b.top>667) continue;
      if(b.right>maxRight){ maxRight=b.right; maxRightEl=el.tagName+(el.id?('#'+el.id):'')+'.'+cls(el).slice(0,24); }
    }
    return {
      title:(q('.tb-title b')||{}).textContent||'',
      kicker:(q('.kicker')||{}).textContent||'',
      opsChip:(q('.ops-chip')||{}).textContent||'',
      missionTitle:(q('.mission h2')||{}).textContent||'',
      missionText:((q('#missionText')||{}).innerText||'').trim(),
      feedback: fb?(fb.innerText||'').trim():'',
      feedbackClass: fb?cls(fb):'',
      feedbackRect: fbR,
      actionbarRect: abR,
      scrollRect: scR,
      feedbackVisibleRatio: visibleRatio,
      btnDisabled: btn?!!btn.disabled:null,
      btnText: btn?(btn.innerText||'').trim():'',
      stagePass: stage?stage.classList.contains('stage-pass'):false,
      hasOverlay: !!q('#overlay'),
      pills,
      choices,
      sliders,
      stageTexts,
      readout,
      nums,
      readoutHash: (()=>{let h=0;for(const t of stageTexts){for(let i=0;i<t.length;i++){h=(h*31+t.charCodeAt(i))|0;}}return h;})(),
      scrollW: scroller?scroller.scrollWidth:0,
      innerW: window.innerWidth,
      maxRight:+maxRight.toFixed(1),
      maxRightEl,
      clips,
      svgTexts,
      overlaps,
      cardDone:(()=>{const c=q('.station[data-id="'+ (window.__strict3Level||'') +'"]');return c?c.classList.contains('done'):null;})()
    };
  })()`;
}

async function snapshot() { return await evaluate(snapExpr()); }

async function homeCounts() {
  return await evaluate(`(() => {
    const q=s=>document.querySelector(s);
    const scroller=document.scrollingElement;
    return {
      stations:document.querySelectorAll('.station').length,
      done:document.querySelectorAll('.station.done').length,
      progressLabel:(q('.progress-label')?(q('.progress-label').textContent||'').trim():''),
      tbCount:(q('.tb-count')?(q('.tb-count').textContent||'').trim():''),
      scrollW:scroller?scroller.scrollWidth:0,
      innerW:window.innerWidth,
      isHome:!!q('.station')
    };
  })()`);
}
const storageSnap = () => evaluate(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);}return o;})()`);
const storageHash = async () => crypto.createHash("sha256").update(JSON.stringify(await storageSnap())).digest("hex").slice(0, 16);

/* ---------------- 可拖元素 / 落点 ---------------- */
async function draggableMetrics() {
  return await evaluate(`(() => {
    const vis=el=>{const cs=getComputedStyle(el);return cs.display!=='none'&&cs.visibility!=='hidden'&&+cs.opacity!==0;};
    const cls=el=>String(el.className&&el.className.baseVal!=null?el.className.baseVal:el.className);
    const out=[]; const seen=new Set();
    const app=document.querySelector('#app'); if(!app) return out;
    app.querySelectorAll('*').forEach(el => {
      let cs; try{cs=getComputedStyle(el);}catch(e){return;}
      if(!vis(el)) return;
      const cur=cs.cursor;
      const c=cls(el);
      const isPaint=/(^|\\s)(cell|tseg|tcell|pcell|scell)(\\s|$)/.test(c);
      const isRange=el.tagName==='INPUT'&&el.type==='range';
      const isGrab=/grab|grabbing|resize|move/.test(cur);
      if(!(isGrab||isPaint||isRange)) return;
      let anc=el.parentElement;
      while(anc && anc.id!=='app'){
        const acs=getComputedStyle(anc); const acls=cls(anc);
        if(/grab|grabbing|resize|move/.test(acs.cursor)||/(^|\\s)(cell|tseg|tcell|pcell|scell)(\\s|$)/.test(acls)||(anc.tagName==='INPUT'&&anc.type==='range')) return;
        anc=anc.parentElement;
      }
      const b=el.getBoundingClientRect();
      // SVG <g> 的真实热区可能只是其中一个透明手柄；取所有可接收指针的子元素并集
      let eb={left:b.left,top:b.top,right:b.right,bottom:b.bottom,width:b.width,height:b.height};
      if(el.ownerSVGElement && el.tagName.toLowerCase()==='g'){
        let l=Infinity,t=Infinity,r=-Infinity,bt=-Infinity;
        for(const c of el.children){
          let ccs; try{ccs=getComputedStyle(c);}catch(e){continue;}
          if(ccs.display==='none'||ccs.visibility==='hidden'||ccs.pointerEvents==='none') continue;
          const cb=c.getBoundingClientRect(); if(cb.width<1||cb.height<1) continue;
          l=Math.min(l,cb.left); t=Math.min(t,cb.top); r=Math.max(r,cb.right); bt=Math.max(bt,cb.bottom);
        }
        if(Number.isFinite(l) && r>l && bt>t) eb={left:l,top:t,right:r,bottom:bt,width:r-l,height:bt-t};
      }
      let w=eb.width,h=eb.height;
      if(el._hitpad && el._hitpad.isConnected){
        const pr=el._hitpad.getBoundingClientRect();
        w=Math.max(w,pr.width); h=Math.max(h,pr.height);
      }
      if(w<0.5||h<0.5) return;
      // unique-ish css path
      let sel;
      if(el.id) sel='#'+el.id;
      else {
        const t=el.tagName.toLowerCase();
        const c0=(c.split(/\\s+/)[0]||'').trim();
        sel=t+(c0?('.'+c0):'');
      }
      const key=[el.tagName,c,Math.round(b.left),Math.round(b.top),Math.round(w),Math.round(h)].join('|');
      if(seen.has(key)) return; seen.add(key);
      out.push({tag:el.tagName,id:el.id||'',cls:c.slice(0,40),sel,w:+w.toFixed(1),h:+h.toFixed(1),
        min:+Math.min(w,h).toFixed(1),cursor:cur,paint:isPaint,range:isRange,
        rect:{left:+eb.left.toFixed(1),top:+eb.top.toFixed(1),right:+eb.right.toFixed(1),bottom:+eb.bottom.toFixed(1),width:+eb.width.toFixed(1),height:+eb.height.toFixed(1)},
        bboxRect:{left:+b.left.toFixed(1),top:+b.top.toFixed(1),right:+b.right.toFixed(1),bottom:+b.bottom.toFixed(1),width:+b.width.toFixed(1),height:+b.height.toFixed(1)},
        text:(el.textContent||'').trim().slice(0,24)});
    });
    return out;
  })()`);
}
async function slotMetrics() {
  return await evaluate(`(() => {
    const cls=el=>String(el.className&&el.className.baseVal!=null?el.className.baseVal:el.className);
    const sels='[data-slot],.slot,.slots,.drop,.dropzone,.droptarget,.target-box,.zone,.bin,.tgt,.slotzone,.target';
    const out=[];
    for(const el of document.querySelectorAll(sels)){
      const cs=getComputedStyle(el); if(cs.display==='none'||cs.visibility==='hidden') continue;
      const b=el.getBoundingClientRect(); if(b.width<2||b.height<2) continue;
      out.push({tag:el.tagName,cls:cls(el).slice(0,40),w:+b.width.toFixed(1),h:+b.height.toFixed(1),min:+Math.min(b.width,b.height).toFixed(1)});
    }
    return out;
  })()`);
}
async function firstGrab() {
  return await evaluate(`(() => {
    const vis=el=>{const cs=getComputedStyle(el);return cs.display!=='none'&&cs.visibility!=='hidden'&&+cs.opacity!==0;};
    const cls=el=>String(el.className&&el.className.baseVal!=null?el.className.baseVal:el.className);
    const app=document.querySelector('#app'); if(!app) return null;
    for(const el of app.querySelectorAll('*')){
      let cs; try{cs=getComputedStyle(el);}catch(e){continue;}
      if(!vis(el)) continue;
      const c=cls(el);
      const isPaint=/(^|\\s)(cell|tseg|tcell|pcell|scell)(\\s|$)/.test(c);
      const isRange=el.tagName==='INPUT'&&el.type==='range';
      if(!(/grab|grabbing|resize|move/.test(cs.cursor)||isPaint||isRange)) continue;
      const b=el.getBoundingClientRect(); if(b.width<2||b.height<2) continue;
      let sel; if(el.id) sel='#'+el.id; else { const t=el.tagName.toLowerCase(); const c0=(c.split(/\\s+/)[0]||'').trim(); sel=t+(c0?('.'+c0):''); }
      return {x:b.left+b.width/2,y:b.top+b.height/2,left:b.left,top:b.top,w:b.width,h:b.height,sel,tag:el.tagName,cls:c.slice(0,40),range:isRange,paint:isPaint,value:isRange?el.value:null,min:isRange?+el.min:null,max:isRange?+el.max:null};
    }
    return null;
  })()`);
}

/* ---------------- bbox ---------------- */
async function bboxCheck() {
  return await evaluate(`(() => {
    const out=[]; const svgs=[...document.querySelectorAll('#app svg')]; const seen=new Set();
    const cls=el=>String(el.className&&el.className.baseVal!=null?el.className.baseVal:el.className);
    for(const svg of svgs){
      if(seen.has(svg)) continue; seen.add(svg);
      const sr=svg.getBoundingClientRect();
      for(const el of svg.querySelectorAll('*')){
        if(typeof el.getBBox!=='function') continue;
        try{if(el.closest('defs,clipPath,mask,pattern,marker,symbol')) continue;}catch(e){}
        let b; try{b=el.getBBox();}catch(e){continue;}
        const bad=[];
        if(![b.x,b.y,b.width,b.height].every(Number.isFinite)) bad.push('NaN');
        const lineLike=/^(line|path|polyline)$/i.test(el.tagName);
        if(!lineLike && b.width<=0 && b.height<=0) bad.push('zero-size');
        let offscreen=false, partial=false;
        try{
          const r=el.getBoundingClientRect();
          if(r.width>0.5 && r.height>0.5){
            offscreen=r.right<sr.left-2||r.left>sr.right+2||r.bottom<sr.top-2||r.top>sr.bottom+2;
            partial=r.left<sr.left-2||r.right>sr.right+2||r.top<sr.top-2||r.bottom>sr.bottom+2;
          }
        }catch(e){}
        if(offscreen) bad.push('offscreen'); else if(partial) bad.push('partial');
        if(bad.length) out.push({tag:el.tagName,id:el.id||'',cls:cls(el).slice(0,30),bbox:{x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1)},bad,interactive:/grab|move|resize/.test(getComputedStyle(el).cursor)});
      }
    }
    return out;
  })()`);
}

/* ---------------- 动作执行（复用 ops-config 语义） ---------------- */
function svgPointExpr(svgSel, x, y) {
  return `(() => { const svg=document.querySelector(${JSON.stringify(svgSel || ".board-svg")}); if(!svg) return null; svg.scrollIntoView({block:'center',inline:'center'}); const p=svg.createSVGPoint(); p.x=${+x}; p.y=${+y}; const s=p.matrixTransform(svg.getScreenCTM()); return {x:s.x,y:s.y}; })()`;
}
function selPointExpr(sel) {
  return `(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; const cs=getComputedStyle(el); if(cs.display==='none'||cs.visibility==='hidden') return null; el.scrollIntoView({block:'center',inline:'center'}); const b=el.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height,text:(el.textContent||'').trim().slice(0,30)}; })()`;
}
async function resolvePoint(spec, svgSel) {
  if (!spec) return null;
  if (typeof spec === "string") return await evaluate(selPointExpr(spec));
  if (Array.isArray(spec)) return await evaluate(svgPointExpr(svgSel, spec[0], spec[1]));
  if (spec.sel) return await evaluate(selPointExpr(spec.sel));
  if (spec.xy) return { x: spec.xy[0], y: spec.xy[1] };
  return null;
}
async function touchPath(points, opts = {}) {
  if (!points.length) return;
  const first = points[0];
  await clearTouch();
  await tSend("touchStart", [{ x: first.x, y: first.y, id: 1, radiusX: 7, radiusY: 7, force: 1 }]);
  await sleep(30);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 18));
    for (let k = 1; k <= n; k++) {
      await tSend("touchMove", [{ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n, id: 1, radiusX: 7, radiusY: 7, force: 1 }]);
      await sleep(opts.hold || 14);
    }
  }
  await sleep(40); await tSend("touchEnd", []); await sleep(opts.wait == null ? 280 : opts.wait);
}
async function runAction(a) {
  const t = a.type || "drag";
  if (t === "wait") { await sleep(a.ms || 500); return { type: "wait" }; }
  if (t === "tap") { if (a.sel) await tapSel(a.sel, a.wait || 250); else if (a.at) await touchTap(a.at[0], a.at[1]); return { type: "tap" }; }
  if (t === "range") {
    const info = await evaluate(`(() => {
      const el=document.querySelector(${JSON.stringify(a.sel)}); if(!el) return null;
      el.scrollIntoView({block:'center'}); const b=el.getBoundingClientRect();
      const min=+el.min||0, max=+el.max||100, v=+el.value, pad=9;
      const cur=b.left+pad+(max===min?0:(v-min)/(max-min))*(b.width-pad*2);
      const tgt=b.left+pad+(max===min?0:(${+a.value}-min)/(max-min))*(b.width-pad*2);
      return {sx:cur,sy:b.top+b.height/2,tx:tgt,ty:b.top+b.height/2,value:v};
    })()`);
    if (!info) throw new Error("range not found " + a.sel);
    const before = await evaluate(`document.querySelector(${JSON.stringify(a.sel)}).value`);
    await touchDrag({ x: info.sx, y: info.sy }, { x: info.tx, y: info.ty }, 18, 16, a.wait || 350);
    const after = await evaluate(`document.querySelector(${JSON.stringify(a.sel)}) ? document.querySelector(${JSON.stringify(a.sel)}).value : null`);
    return { type: "range", before, after };
  }
  if (t === "arc") {
    const svgSel = a.svgSel || ".board-svg";
    const center = await evaluate(svgPointExpr(svgSel, a.center[0], a.center[1]));
    const rp = await evaluate(svgPointExpr(svgSel, a.center[0] + a.r, a.center[1]));
    if (!center || !rp) throw new Error("arc anchor missing");
    const r = Math.abs(rp.x - center.x), pts = [];
    const n = a.steps || 48;
    for (let i = 0; i <= n; i++) { const ang = (a.from + (a.to - a.from) * i / n) * Math.PI / 180; pts.push({ x: center.x + r * Math.cos(ang), y: center.y + r * Math.sin(ang) }); }
    await touchPath(pts, { hold: 12, wait: a.wait || 400 });
    return { type: "arc" };
  }
  if (t === "paint") {
    const pts = [];
    if (a.sels) for (const sel of a.sels) { const p = await evaluate(selPointExpr(sel)); if (p) pts.push({ x: p.x, y: p.y }); }
    else if (a.points) { const svgSel = a.svgSel || ".board-svg"; for (const q of a.points) { const p = await evaluate(svgPointExpr(svgSel, q[0], q[1])); if (p) pts.push(p); } }
    if (!pts.length) throw new Error("paint has no points");
    await touchPath(pts, { hold: a.hold || 18, wait: a.wait || 300 });
    return { type: "paint", points: pts.length };
  }
  const svgSel = a.svgSel || ".board-svg";
  const from = await resolvePoint(a.fromSel || a.from, svgSel);
  const to = await resolvePoint(a.toSel || a.to, svgSel);
  if (!from || !to) throw new Error("drag target missing: " + JSON.stringify(a).slice(0, 160));
  await touchDrag(from, to, a.steps || 16, 16, a.wait == null ? 320 : a.wait);
  return { type: "drag", from, to };
}

/* ---------------- 导航 ---------------- */
const fileUrlOf = f => "file://" + encodeURI(path.join(FROZEN, f)).replace(/#/g, "%23");
async function gotoHome(file) {
  await cdp.send("Page.navigate", { url: fileUrlOf(file) });
  await waitLoad();
  await evaluate("localStorage.clear()");
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitLoad();
}
async function openLevel(id) {
  const ok = await tapSel(`.station[data-id="${id}"]`, 350);
  for (let i = 0; i < 60; i++) { if (await evaluate("!!document.querySelector('.level')")) break; await sleep(80); }
  await sleep(700); // 等 hitpad/动画稳定
  return ok;
}
async function backHome() {
  if (await evaluate("!!document.querySelector('#backBtn')")) await tapSel("#backBtn", 350);
  else if (await evaluate("!!window.__ops && typeof window.__ops.renderHome==='function'")) await evaluate("window.__ops.renderHome()");
  for (let i = 0; i < 50; i++) { if (await evaluate("!!document.querySelector('.station')")) break; await sleep(80); }
  await sleep(250);
}

/* ---------------- 单关验收 ---------------- */
function pushIssue(issues, sev, type, level, desc, evidence) { issues.push({ severity: sev, type, level, desc, evidence: evidence || null }); }

async function verifyLevel(no, id, idx, total) {
  const lv = { station: no, level: id, no: String(idx + 1).padStart(2, "0"), result: "PASS", severity: null, evidence: [], issues: [] };
  const screens = [];
  const add = (sev, type, desc, evidence) => { pushIssue(lv.issues, sev, type, id, desc, evidence); };
  const shotName = s => `A-${no}-${lv.no}-${id}-${s}`;

  await openLevel(id);
  const entry = await snapshot();
  const entryShot = await shot(shotName("entry")); screens.push(entryShot);
  const drags = await draggableMetrics();
  const slots = await slotMetrics();
  if (!Array.isArray(drags)) console.log(`DRAGS-ERR ${no}/${id}`, JSON.stringify(drags).slice(0, 400));
  const minDrag = drags.length ? drags.reduce((m, d) => d.min < m.min ? d : m, drags[0]) : null;
  const minSlot = slots.length ? slots.reduce((m, d) => d.min < m.min ? d : m, slots[0]) : null;
  lv.entry = {
    locked: entry.btnDisabled === true,
    btnText: entry.btnText,
    stagePass: entry.stagePass,
    hasOverlay: entry.hasOverlay,
    feedback: entry.feedback,
    missionTitle: entry.missionTitle,
    missionText: entry.missionText,
    currentReadout: entry.readout,
    currentNumbers: entry.nums,
    targetText: entry.missionText,
    pills: entry.pills,
    stepCount: entry.pills.length,
    choices: entry.choices,
    sliderCount: entry.sliders.length,
    scrollW: entry.scrollW,
    innerW: entry.innerW,
    overflowPx: Math.max(0, entry.scrollW - entry.innerW),
    maxRight: entry.maxRight,
    maxRightEl: entry.maxRightEl
  };
  lv.hit = { draggables: drags.length, min: minDrag, slots: slots.length, minSlot, all: drags };
  lv.bbox = await bboxCheck();
  lv.text = { clips: entry.clips, overlaps: entry.overlaps, svgTexts: entry.svgTexts };
  lv.evidence.push(entryShot);

  // A1 进入锁定
  if (!(entry.btnDisabled === true && !entry.stagePass && !entry.hasOverlay)) {
    add("P0", "进入即达标/未锁定", JSON.stringify({ disabled: entry.btnDisabled, stagePass: entry.stagePass, overlay: entry.hasOverlay, feedback: entry.feedback }), entryShot);
  }
  // A2 步骤数
  if (!(entry.pills.length >= 2 && entry.pills.length <= 3)) add("P1", "步骤条数量异常", `stepCount=${entry.pills.length}`, entryShot);
  // A5 选择/输入
  if (entry.choices.length > 0) add("P1", "选择题/文本输入", JSON.stringify(entry.choices.slice(0, 5)), entryShot);
  // A10 横向溢出
  if (entry.scrollW > entry.innerW + 1) add("P1", "进入时横向溢出", `scrollW=${entry.scrollW} innerW=${entry.innerW}`, entryShot);
  // A4 热区
  if (minDrag && minDrag.min < 44) add("P1", "可拖热区<44", `${minDrag.sel || minDrag.cls} ${minDrag.w}x${minDrag.h}`, entryShot);
  else if (!minDrag) add("P1", "无可拖元素", "draggableMetrics 为空", entryShot);
  if (minSlot && minSlot.min < 44) add("P1", "落点热区<44", `${minSlot.cls} ${minSlot.w}x${minSlot.h}`, entryShot);
  // bbox
  for (const b of lv.bbox) {
    if (b.bad.includes("NaN")) add("P1", "bbox NaN", JSON.stringify(b), entryShot);
    else if (b.bad.includes("zero-size")) add(b.interactive ? "P1" : "P2", "bbox 零尺寸", JSON.stringify(b), entryShot);
    else add("P2", "bbox 越界", JSON.stringify(b), entryShot);
  }
  // text
  for (const c of entry.clips) add(/ellipsis/.test(c.detail.textOverflow) ? "P2" : "P1", "文字截断", JSON.stringify(c), entryShot);
  for (const o of entry.overlaps) add(o.ratio > 0.25 ? "P1" : "P2", "文字重叠", JSON.stringify(o), entryShot);
  for (const s of entry.svgTexts) add("P2", "SVG文本测量告警", JSON.stringify(s), entryShot);

  // A4 边缘 2px 实拖（按热区从小到大尝试当前可拖元素，避免测到尚未激活的后续步骤元素）
  const edge = { attempted: false, triggered: false, target: null, attempts: 0, midMoved: false, midHashChanged: false, screenshot: null, before: null, during: null };
  const candidates = [...drags].sort((a, b) => a.min - b.min).filter((d, i, arr) => arr.findIndex(x => x.sel === d.sel) === i).slice(0, 4);
  for (let ci = 0; ci < candidates.length; ci++) {
    if (ci > 0) { await backHome(); await openLevel(id); }
    const edgeTarget = candidates[ci];
    const freshDrags = await draggableMetrics();
    const fresh = Array.isArray(freshDrags) ? freshDrags.find(d => d.sel === edgeTarget.sel) : null;
    if (!fresh) continue;
    const before = await snapshot();
    const pathExpr = JSON.stringify(fresh.sel);
    const b0 = await evaluate(`(() => { const el=document.querySelector(${pathExpr}); if(!el) return null; const b=el.getBoundingClientRect(); return {left:b.left,top:b.top,right:b.right,bottom:b.bottom,width:b.width,height:b.height}; })()`);
    const dom0 = await evaluate(`(() => { const el=document.querySelector(${pathExpr}); if(!el) return null; const cs=getComputedStyle(el); return {bodyCount:document.body.getElementsByTagName('*').length, style:el.getAttribute('style')||'', opacity:cs.opacity}; })()`);
    const er = fresh.rect || b0;
    if (!er || er.width <= 2) continue;
    edge.attempted = true; edge.attempts++;
    const sx = Math.max(1, er.left + 2), sy = er.top + er.height / 2;
    // 滑杆只做水平长拖；其余控件斜向拖出，同时覆盖只认水平/只认垂直位移的实现
    let ex, ey;
    if (fresh.range) {
      let dirx = sx > 187 ? 1 : -1;
      if (sx + dirx * 60 < 2 || sx + dirx * 60 > 373) dirx = -dirx;
      ex = Math.max(2, Math.min(373, sx + dirx * Math.max(60, er.width * 0.6)));
      ey = sy;
    } else {
      let dirx = sx > 187 ? 1 : -1;
      if (sx + dirx * 32 < 2 || sx + dirx * 32 > 373) dirx = -dirx;
      ex = Math.max(2, Math.min(373, sx + dirx * 32));
      ey = Math.max(74, Math.min(665, sy + 32));
    }
    await clearTouch();
    await tSend("touchStart", [{ x: sx, y: sy, id: 1, radiusX: 4, radiusY: 4, force: 1 }]);
    await sleep(30);
    for (let i = 1; i <= 8; i++) { await tSend("touchMove", [{ x: sx + (ex - sx) * i / 8, y: sy + (ey - sy) * i / 8, id: 1, radiusX: 4, radiusY: 4, force: 1 }]); await sleep(16); }
    await sleep(60);
    const b1 = await evaluate(`(() => { const el=document.querySelector(${pathExpr}); if(!el) return null; const b=el.getBoundingClientRect(); return {left:b.left,top:b.top,right:b.right,bottom:b.bottom,width:b.width,height:b.height}; })()`);
    const dom1 = await evaluate(`(() => { const el=document.querySelector(${pathExpr}); if(!el) return null; const cs=getComputedStyle(el); return {bodyCount:document.body.getElementsByTagName('*').length, style:el.getAttribute('style')||'', opacity:cs.opacity}; })()`);
    const mid = await snapshot();
    const moved = !!(b0 && b1) && (Math.abs(b1.left - b0.left) > 2 || Math.abs(b1.top - b0.top) > 2 || Math.abs(b1.width - b0.width) > 2);
    const domChanged = !!(dom0 && dom1) && (dom0.bodyCount !== dom1.bodyCount || dom0.style !== dom1.style || dom0.opacity !== dom1.opacity);
    const hashChanged = before.readoutHash !== mid.readoutHash;
    const fbChanged = before.feedback !== mid.feedback;
    const pillsChanged = JSON.stringify(before.pills.map(p => p.cls)) !== JSON.stringify(mid.pills.map(p => p.cls));
    const triggered = moved || domChanged || hashChanged || fbChanged || pillsChanged;
    edge.midMoved = moved; edge.midHashChanged = hashChanged; edge.midDomChanged = domChanged;
    edge.before = { bbox: b0, feedback: before.feedback, readoutHash: before.readoutHash, dom: dom0 };
    edge.during = { bbox: b1, feedback: mid.feedback, readoutHash: mid.readoutHash, dom: dom1 };
    edge.details = edge.details || [];
    edge.details.push({ target: edgeTarget.sel, triggered, moved, domChanged, hashChanged, fbChanged, pillsChanged, bboxBefore: b0, bboxDuring: b1 });
    if (triggered) {
      edge.triggered = true; edge.target = edgeTarget.sel;
      edge.screenshot = await shot(shotName("edge"));
      lv.evidence.push(edge.screenshot);
    }
    // 回到原位并松手
    for (let i = 8; i >= 0; i--) { await tSend("touchMove", [{ x: sx + (ex - sx) * i / 8, y: sy + (ey - sy) * i / 8, id: 1, radiusX: 4, radiusY: 4, force: 1 }]); await sleep(14); }
    await sleep(30); await tSend("touchEnd", []); await sleep(250);
    if (triggered) break;
  }
  if (edge.attempted && !edge.triggered) {
    const eshot = await shot(shotName("edge")); lv.evidence.push(eshot); edge.screenshot = eshot;
    add("P1", "热区边缘2px触摸无效", JSON.stringify({ attempts: edge.attempts, candidates: candidates.map(c => c.sel) }), eshot);
  }
  lv.edge = edge;
  // 回首页重开，清掉边缘试拖的中间状态
  await backHome(); await openLevel(id);

  // A6 错拖
  const mis = { method: null, feedback: "", feedbackClass: "", btnDisabled: null, stagePass: false, storageChanged: false, negativeWords: false, screenshot: null };
  const storageBefore = await storageHash();
  const stBefore = await storageSnap();
  let misOk = false;
  if (configLevel(id).mis) {
    try { await runAction(configLevel(id).mis); mis.method = "config-mis:" + (configLevel(id).mis.type || "drag"); misOk = true; } catch (e) { mis.error = String(e).slice(0, 200); }
  }
  if (!misOk) {
    const g = await firstGrab();
    if (g && g.range) {
      const info = await evaluate(`(() => {
        const el=document.querySelector(${JSON.stringify(g.sel)}); if(!el) return null;
        el.scrollIntoView({block:'center'});
        const b=el.getBoundingClientRect(); const min=+el.min||0, max=+el.max||100, v=+el.value, pad=9;
        const sx=b.left+pad+(max===min?0:(v-min)/(max-min))*(b.width-pad*2);
        const dir = (v < max) ? 1 : -1;
        return {sx, sy:b.top+b.height/2, tx:sx+dir*40, ty:b.top+b.height/2, value:v, min, max};
      })()`);
      if (info) {
        await touchDrag({ x: info.sx, y: info.sy }, { x: Math.max(2, Math.min(373, info.tx)), y: info.ty }, 14, 14, 350);
        mis.method = "滑杆拖到错误数值";
      }
    } else if (g) {
      const stageRect = await evaluate(`(() => { const el=document.querySelector('.stage'); if(!el) return null; const b=el.getBoundingClientRect(); return {left:b.left,right:b.right,top:b.top,bottom:b.bottom}; })()`);
      const to = { x: Math.max(12, Math.min(360, (stageRect ? stageRect.left + 18 : 20))), y: Math.max(110, Math.min(600, (stageRect ? stageRect.bottom - 18 : 560))) };
      await touchDrag({ x: g.x, y: g.y }, to, 18, 14, 260);
      await touchDrag(to, { x: g.x, y: g.y }, 18, 14, 420);
      mis.method = "拖出再拖回";
    } else { mis.method = "无可用可拖元素"; add("P1", "无法构造错拖", "firstGrab=null", entryShot); }
  }
  await sleep(450);
  const afterMis = await snapshot();
  const stAfter = await storageSnap();
  Object.assign(mis, {
    feedback: afterMis.feedback, feedbackClass: afterMis.feedbackClass,
    btnDisabled: afterMis.btnDisabled, stagePass: afterMis.stagePass,
    storageChanged: JSON.stringify(stBefore) !== JSON.stringify(stAfter),
    negativeWords: /错误|失败|扣分|扣掉|惩罚/.test(afterMis.feedback),
    storageHashBefore: storageBefore, storageHashAfter: await storageHash(),
    screenshot: await shot(shotName("mis"))
  });
  lv.evidence.push(mis.screenshot);
  lv.mis = mis;
  if (mis.storageChanged) add("P0", "错拖写进度", JSON.stringify({ before: stBefore, after: stAfter }), mis.screenshot);
  if (afterMis.btnDisabled !== true || afterMis.stagePass) add("P0", "错拖后解锁", JSON.stringify({ disabled: afterMis.btnDisabled, stagePass: afterMis.stagePass }), mis.screenshot);
  if (mis.negativeWords) add("P0", "错拖惩罚性文案", afterMis.feedback, mis.screenshot);
  // 重开
  await backHome(); await openLevel(id);

  // A3 实际操作 / A7 达标
  const cfg = configLevel(id);
  const acts = (cfg.actions || []);
  const realActs = acts.filter(a => (a.type || "drag") !== "wait");
  const actionLog = [];
  let executed = 0, passed = false, midShot = null, passShot = null;
  for (const a of acts) {
    const isWait = (a.type || "drag") === "wait";
    let res = null;
    try { res = await runAction(a); } catch (e) { actionLog.push({ index: executed, type: a.type || "drag", error: String(e).slice(0, 240) }); break; }
    if (isWait) continue;
    executed++;
    await sleep(a.wait != null ? Math.min(a.wait, 500) : 280);
    const s = await snapshot();
    actionLog.push({ index: executed, type: a.type || "drag", result: res, feedback: s.feedback.slice(0, 140), btnDisabled: s.btnDisabled, stagePass: s.stagePass,
      pills: s.pills.map(p => p.cls), readout: s.readout.slice(0, 160) });
    if (s.scrollW > s.innerW + 1) add("P1", "操作中横向溢出", `scrollW=${s.scrollW} innerW=${s.innerW}`, null);
    if (executed === 1) { midShot = await shot(shotName("mid")); lv.evidence.push(midShot); }
    if (s.btnDisabled === false || s.stagePass || s.hasOverlay) { passed = true; break; }
  }
  if (!passed) {
    await sleep(1200);
    const s = await snapshot();
    passed = !!(s.btnDisabled === false || s.stagePass || s.hasOverlay);
    if (passed) actionLog.push({ index: "late", note: "延时后达标" });
  }
  const after = await snapshot();
  passShot = await shot(shotName(passed ? "pass" : "fail")); lv.evidence.push(passShot);
  lv.actions = { stepCount: entry.pills.length, configActions: realActs.length, executed, passed, log: actionLog };
  if (!passed) add("P1", "按规定动作未能达标", JSON.stringify(actionLog.slice(-3)), passShot);
  if (executed > 3) add("P1", "单关实际动作>3", `executed=${executed}`, passShot);
  if (passed && executed !== entry.pills.length) {
    if (executed < entry.pills.length || executed > 3) add("P1", "动作数与步骤条不一致", `steps=${entry.pills.length} executed=${executed}`, passShot);
    else add("P2", "动作数多于步骤条（重复动作合并在同一步）", `steps=${entry.pills.length} executed=${executed}`, passShot);
  }
  if (passed) {
    lv.prePass = { missionText: after.missionText, readout: after.readout };
    lv.unlock = {
      btnDisabled: after.btnDisabled, btnText: after.btnText,
      pillsDone: after.pills.filter(p => /done/.test(p.cls)).length, pillsTotal: after.pills.length,
      stagePass: after.stagePass, feedback: after.feedback
    };
    if (after.btnDisabled !== false) add("P1", "达标后主按钮未解锁", JSON.stringify(lv.unlock), passShot);
    else if (!/完成这一关/.test(after.btnText)) add("P2", "主按钮文案异常", after.btnText, passShot);
    if (after.pills.length && after.pills.filter(p => /done/.test(p.cls)).length !== after.pills.length) add("P1", "步骤未全部完成却解锁", JSON.stringify(lv.unlock), passShot);
    // A13 反馈遮挡
    const fbR = after.feedbackRect, abR = after.actionbarRect;
    const occluded = !!(fbR && abR && fbR.bottom > abR.top + 1);
    lv.occlusion = { feedbackRect: fbR, actionbarRect: abR, visibleRatio: after.feedbackVisibleRatio, occluded };
    if (occluded) add("P1", "反馈被底栏遮挡", JSON.stringify(lv.occlusion), passShot);
    if (after.feedbackVisibleRatio != null && after.feedbackVisibleRatio < 0.9) add("P1", "反馈可见比例<0.9", `ratio=${after.feedbackVisibleRatio}`, passShot);
    // 操作中/达标横向溢出
    if (after.scrollW > after.innerW + 1) add("P1", "达标时横向溢出", `scrollW=${after.scrollW} innerW=${after.innerW}`, passShot);
    // 达标态 bbox
    const bbPass = await bboxCheck();
    lv.bboxPass = bbPass;
    for (const b of bbPass) {
      if (b.bad.includes("NaN")) add("P1", "达标态 bbox NaN", JSON.stringify(b), passShot);
      else if (b.bad.includes("zero-size") && b.interactive) add("P1", "达标态可交互元素零尺寸", JSON.stringify(b), passShot);
      else if (b.bad.includes("offscreen") && b.interactive) add("P1", "达标态可交互元素越界", JSON.stringify(b), passShot);
      else add("P2", "达标态 bbox 告警", JSON.stringify(b), passShot);
    }
  }

  // A8 完成弹层
  if (passed) {
    await tapSel("#mainBtn", 300);
    for (let i = 0; i < 40; i++) { if (await evaluate("!!document.querySelector('#overlay .completion')")) break; await sleep(100); }
    await sleep(450);
    const modal = await evaluate(`(() => {
      const c=document.querySelector('#overlay .completion'); if(!c) return null;
      const q=s=>c.querySelector(s);
      const b=c.getBoundingClientRect();
      const btns=[...c.querySelectorAll('button')].map(x=>({id:x.id||'',text:(x.textContent||'').trim()}));
      return {
        text:(c.innerText||'').trim(),
        hasKicker:!!q('.comp-kicker'),
        hasBadge:!!q('.comp-badge'),
        hasTitle:!!q('h2'),
        hasBody:!!q('.comp-body'),
        takeawayLabel:(q('.takeaway span')||{}).textContent||'',
        takeawayText:((q('.takeaway p')||{}).textContent||'').trim(),
        hasNext:!!q('#compNext'),
        replayText:((q('#compReplay')||q('#compRetry')||{}).textContent||'').trim(),
        replayId:q('#compReplay')?'#compReplay':(q('#compRetry')?'#compRetry':''),
        buttons:btns,
        anchors:c.querySelectorAll('a').length,
        rect:{top:+b.top.toFixed(1),left:+b.left.toFixed(1),right:+b.right.toFixed(1),bottom:+b.bottom.toFixed(1),width:+b.width.toFixed(1),height:+b.height.toFixed(1)},
        scrollH:c.scrollHeight, clientH:c.clientHeight,
        overflowY:c.scrollHeight>c.clientHeight+2
      };
    })()`);
    lv.modal = modal;
    lv.modalScreenshot = await shot(shotName("modal")); lv.evidence.push(lv.modalScreenshot);
    if (!modal) add("P0", "完成弹层缺失", "#overlay .completion 不存在", lv.modalScreenshot);
    else {
      if (!modal.hasKicker || !modal.hasBadge || !modal.hasTitle || !modal.hasBody || !modal.hasNext) add("P0", "弹层结构不完整", JSON.stringify({ k: modal.hasKicker, b: modal.hasBadge, t: modal.hasTitle, body: modal.hasBody, next: modal.hasNext }), lv.modalScreenshot);
      if (!/这说明什么/.test(modal.takeawayLabel)) add("P1", "弹层缺「这说明什么」标签", modal.takeawayLabel, lv.modalScreenshot);
      if (!modal.takeawayText) add("P1", "弹层「这说明什么」无文案", "", lv.modalScreenshot);
      if (modal.rect.width > 375 || modal.rect.left < -1 || modal.rect.right > 376) add("P1", "弹层横向越界", JSON.stringify(modal.rect), lv.modalScreenshot);
      if (modal.anchors > 0) add("P0", "弹层 DOM 被未转义标签破坏", `anchors=${modal.anchors}`, lv.modalScreenshot);
    }
    // A8+ 再来一次
    const replaySel = modal && modal.replayId ? modal.replayId : null;
    const replay = { present: !!(modal && modal.replayId), text: modal ? modal.replayText : "", clicked: false, reopened: false, relocked: null, targetChanged: null, before: null, after: null, screenshot: null };
    if (replay.present) {
      const beforeMission = lv.prePass ? lv.prePass.missionText : "";
      const beforeReadout = lv.prePass ? lv.prePass.readout : "";
      replay.before = { mission: beforeMission, readout: beforeReadout };
      await tapSel(replaySel, 400);
      for (let i = 0; i < 40; i++) { if (await evaluate("!!document.querySelector('.level') && !document.querySelector('#overlay')")) break; await sleep(100); }
      await sleep(650);
      const s = await snapshot();
      replay.clicked = true;
      replay.reopened = !s.hasOverlay && !!s.title;
      replay.relocked = s.btnDisabled === true;
      replay.after = { mission: s.missionText, readout: s.readout, btnDisabled: s.btnDisabled, stagePass: s.stagePass };
      replay.targetChanged = (beforeMission !== s.missionText) || (beforeReadout !== s.readout);
      replay.screenshot = await shot(shotName("replay")); lv.evidence.push(replay.screenshot);
      if (!replay.reopened) add("P1", "再来一次未能重开关卡", JSON.stringify(replay), replay.screenshot);
      if (!replay.relocked) add("P1", "再来一次重开后按钮未锁定", JSON.stringify(replay.after), replay.screenshot);
      if (!replay.targetChanged) add("P2", "再来一次目标值未变化", JSON.stringify({ before: replay.before, after: replay.after }), replay.screenshot);
    } else {
      add("P2", "无「换个数字再来一次」", JSON.stringify(modal ? modal.buttons : []), lv.modalScreenshot);
    }
    lv.replay = replay;
  } else {
    lv.modal = null; lv.replay = null;
  }

  // A9 真刷新持久化
  await backHome();
  if (!(await evaluate("!!document.querySelector('.station')"))) {
    // 兜底：直接以文件重新进入首页
    await cdp.send("Page.navigate", { url: fileUrlOf(fileOf(no).file) }); await waitLoad();
  }
  const homeBefore = await homeCounts();
  const storeBefore = await storageSnap();
  const cardBefore = await evaluate(`(() => { const c=document.querySelector('.station[data-id=${JSON.stringify(id)}]'); return c?c.classList.contains('done'):null; })()`);
  const reloadBeforeShot = null;
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitLoad(); await sleep(400);
  const homeAfter = await homeCounts();
  const storeAfter = await storageSnap();
  const cardAfter = await evaluate(`(() => { const c=document.querySelector('.station[data-id=${JSON.stringify(id)}]'); return c?c.classList.contains('done'):null; })()`);
  const persisted = !!cardAfter && JSON.stringify(homeBefore) === JSON.stringify(homeAfter);
  const storeHasLevel = JSON.stringify(storeAfter).includes(id);
  lv.persistence = {
    before: homeBefore, after: homeAfter, cardBefore, cardAfter,
    storageHasLevel: storeHasLevel, consistent: persisted,
    screenshot: await shot(shotName("reload"))
  };
  lv.evidence.push(lv.persistence.screenshot);
  if (passed) {
    if (!cardAfter) add("P0", "刷新后完成卡片丢失", JSON.stringify(lv.persistence), lv.persistence.screenshot);
    if (!lv.persistence.consistent) add("P0", "刷新后进度不一致", JSON.stringify({ before: homeBefore, after: homeAfter }), lv.persistence.screenshot);
    if (!storeHasLevel) add("P0", "localStorage 未保存该关", JSON.stringify(storeAfter), lv.persistence.screenshot);
  }
  // 首页/刷新时溢出
  if (homeAfter.scrollW > homeAfter.innerW + 1) add("P1", "首页横向溢出", `scrollW=${homeAfter.scrollW}`, lv.persistence.screenshot);

  // 汇总本关
  const p0 = lv.issues.filter(i => i.severity === "P0").length;
  const p1 = lv.issues.filter(i => i.severity === "P1").length;
  lv.result = (p0 || p1) ? "FAIL" : "PASS";
  lv.severity = p0 ? "P0" : (p1 ? "P1" : (lv.issues.some(i => i.severity === "P2") ? "P2" : null));
  return lv;
}

/* ---------------- 每站 ---------------- */
let CONFIG_CACHE = null;
function configLevel(id) {
  if (!CONFIG_CACHE) { try { CONFIG_CACHE = JSON.parse(fs.readFileSync(path.join(ROOT, `chrome-verify/ops-configs/${CURRENT_STATION}.json`), "utf8")); } catch { CONFIG_CACHE = { levels: {} }; } }
  return (CONFIG_CACHE.levels || {})[id] || {};
}
let CURRENT_STATION = null;

function consoleCaptureSetup() {
  cdp.on("Runtime.consoleAPICalled", p => {
    if (p.type !== "error" && p.type !== "warning") return;
    consoleAll.push({ seq: ++evSeq, kind: "console." + p.type, text: (p.args || []).map(a => a.value ?? a.description ?? "").join(" ").slice(0, 400) });
  });
  cdp.on("Runtime.exceptionThrown", p => {
    const d = p.exceptionDetails || {};
    consoleAll.push({ seq: ++evSeq, kind: "exception", text: (d.exception && (d.exception.description || d.exception.value)) || d.text || "" });
  });
  cdp.on("Log.entryAdded", p => {
    const e = p.entry || {};
    if (e.level === "error" || e.level === "warning") {
      consoleAll.push({ seq: ++evSeq, kind: "log." + (e.source || "") + "." + e.level, text: (e.text || "").slice(0, 400) });
    }
  });
}

async function verifyStation(no) {
  CURRENT_STATION = no; CONFIG_CACHE = null;
  const f = fileOf(no);
  resetStationConsole();
  const result = {
    station: no, file: f.file, fileSha256: f.sha256, version: MANIFEST.version,
    type: "A", viewport: "375x667@2", testedAt: new Date().toISOString(),
    levels: [], issues: [], homeCounts: null, console: { errors: [], warnings: [] }, result: "PASS", counts: { p0: 0, p1: 0, p2: 0 }
  };
  await gotoHome(f.file);
  const home0 = await homeCounts();
  const homeShot = await shot(`A-${no}-home`); result.homeScreenshot = homeShot;
  // 刷新前后首页一致
  await cdp.send("Page.reload", { ignoreCache: true }); await waitLoad(); await sleep(300);
  const home1 = await homeCounts();
  result.homeCounts = { before: home0, afterReload: home1, consistent: JSON.stringify(home0) === JSON.stringify(home1) };
  if (home1.scrollW > home1.innerW + 1) pushIssue(result.issues, "P1", "首页横向溢出", null, `scrollW=${home1.scrollW} innerW=${home1.innerW}`, homeShot);
  const ids = await evaluate("[...document.querySelectorAll('.station')].map(b=>b.dataset.id)");
  result.levelIds = ids;
  // 首页关卡数 / 进度分母
  const denom = (home1.progressLabel.match(/\/\s*(\d+)/) || [])[1];
  result.homeCounts.denominator = denom ? +denom : null;
  result.homeCounts.stationCount = home1.stations;
  result.homeCounts.tbCount = home1.tbCount;
  if (denom && +denom !== home1.stations) pushIssue(result.issues, "P1", "首页关卡数与进度分母不一致", null, `stations=${home1.stations} denom=${denom}`, homeShot);
  if (home1.tbCount === "") pushIssue(result.issues, "P2", "首页 .tb-count 为空", null, `tbCount=""`, homeShot);
  if (home0.stations !== home1.stations) pushIssue(result.issues, "P1", "首页刷新前后关卡数不一致", null, JSON.stringify({ before: home0, after: home1 }), homeShot);

  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const seqStart = evSeq;
    try {
      const lv = await verifyLevel(no, id, i, ids.length);
      // 本关 console
      const evs = consoleAll.filter(e => e.seq > seqStart);
      const errs = evs.filter(e => /exception|error/.test(e.kind));
      const warns = evs.filter(e => /warning/.test(e.kind));
      lv.console = { errors: errs, warnings: warns };
      for (const e of errs) pushIssue(lv.issues, "P1", "console error/exception", id, e.kind + ": " + e.text, lv.evidence[0]);
      for (const e of warns) pushIssue(lv.issues, "P2", "console warning", id, e.kind + ": " + e.text, lv.evidence[0]);
      const p0 = lv.issues.filter(x => x.severity === "P0").length;
      const p1 = lv.issues.filter(x => x.severity === "P1").length;
      lv.result = (p0 || p1) ? "FAIL" : "PASS";
      lv.severity = p0 ? "P0" : (p1 ? "P1" : (lv.issues.some(x => x.severity === "P2") ? "P2" : null));
      result.levels.push(lv);
      console.log(`[${no}] ${id}: ${lv.result}${lv.severity ? "/" + lv.severity : ""} steps=${lv.entry.stepCount} acts=${lv.actions.executed} minHit=${lv.hit.min ? lv.hit.min.w + "x" + lv.hit.min.h : "-"} clip=${lv.text.clips.length} ov=${lv.text.overlaps.length} bbox=${lv.bbox.length}`);
    } catch (e) {
      const lv = { station: no, level: id, no: String(i + 1).padStart(2, "0"), result: "BLOCKED", severity: "P1", evidence: [], issues: [{ severity: "P1", type: "执行异常", level: id, desc: String(e).slice(0, 400), evidence: null }] };
      result.levels.push(lv);
      console.log(`[${no}] ${id}: BLOCKED ${e.message}`);
    }
  }
  // 汇总 issues（去重合并同 type/desc）
  for (const lv of result.levels) {
    for (const it of (lv.issues || [])) result.issues.push({ ...it, level: lv.level });
  }
  const p0 = result.issues.filter(i => i.severity === "P0").length;
  const p1 = result.issues.filter(i => i.severity === "P1").length;
  const p2 = result.issues.filter(i => i.severity === "P2").length;
  result.counts = { p0, p1, p2 };
  result.result = (p0 || p1) ? "FAIL" : "PASS";
  const allErrs = consoleAll.filter(e => /exception|error/.test(e.kind));
  const allWarns = consoleAll.filter(e => /warning/.test(e.kind));
  result.console = { errors: allErrs, warnings: allWarns };
  fs.writeFileSync(path.join(STATIONS_DIR, `station-${no}.json`), JSON.stringify(result, null, 2));
  console.log(`${no}: ${result.result} P0=${p0} P1=${p1} P2=${p2} levels=${result.levels.length}`);
  return result;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  if (MODE === "report") { buildReport(); chrome.kill("SIGKILL"); return; }
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  cdp = new CDP(targets.find(x => x.type === "page").webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, screenWidth: 375, screenHeight: 667 });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  consoleCaptureSetup();
  let bad = 0;
  for (const no of STATIONS) {
    try { const r = await verifyStation(no); if (r.result === "FAIL") bad++; }
    catch (e) {
      console.log(`${no}: STATION ERROR ${e.message}`);
      fs.writeFileSync(path.join(STATIONS_DIR, `station-${no}.json`), JSON.stringify({ station: no, file: fileOf(no).file, type: "A", result: "BLOCKED", error: e.message, levels: [], issues: [] }, null, 2));
      bad++;
    }
  }
  cdp.ws.close(); chrome.kill("SIGKILL");
  process.exit(bad ? 1 : 0);
}

/* ---------------- 报告 ---------------- */
function readStations() {
  const out = [];
  for (const no of STATIONS) {
    const p = path.join(STATIONS_DIR, `station-${no}.json`);
    if (fs.existsSync(p)) { try { out.push(JSON.parse(fs.readFileSync(p, "utf8"))); } catch {} }
  }
  return out;
}
function buildReport() {
  const stations = readStations();
  const allLevels = stations.flatMap(s => s.levels || []);
  const issues = [];
  for (const s of stations) for (const it of (s.issues || [])) issues.push({ ...it, station: s.station });
  const p0 = issues.filter(i => i.severity === "P0").length;
  const p1 = issues.filter(i => i.severity === "P1").length;
  const p2 = issues.filter(i => i.severity === "P2").length;
  const overall = (stations.length === 15 && stations.every(s => s.result === "PASS")) ? (p2 ? "PASS（带问题）" : "PASS") : "FAIL";
  const L = [];
  L.push("# 数学发明家 11–25 站（A 类 · 分层操作版）严格验收报告");
  L.push("");
  L.push("> 只读验收：全程只打开 `chrome-verify/acceptance-11-34/frozen/` 冻结副本，未修改任何站点 HTML/CSS/JS 或进度数据。");
  L.push(`> 版本：\`${MANIFEST.version}\`；环境：Chrome for Testing 158.0.8127.91，375×667 @2，DPR 2，CDP 触摸指针（Input.dispatchTouchEvent）。`);
  L.push(`> 执行时间：${new Date().toISOString()}`);
  L.push("");
  L.push(`## 结论：**${overall}**`);
  L.push("");
  L.push("| 站点 | 文件 | 关卡完成 | P0 | P1 | P2 | 本站结果 | 主要问题 | 证据目录 |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const s of stations) {
    const lv = s.levels || [];
    const done = lv.filter(x => x.result === "PASS" || x.result === "FAIL").length;
    const p0s = (s.issues || []).filter(i => i.severity === "P0").length;
    const p1s = (s.issues || []).filter(i => i.severity === "P1").length;
    const p2s = (s.issues || []).filter(i => i.severity === "P2").length;
    const main = [...new Set((s.issues || []).filter(i => i.severity === "P0" || i.severity === "P1").map(i => i.type))].slice(0, 4).join("、") || "—";
    L.push(`| ${s.station} | ${s.file} | ${done}/${lv.length} | ${p0s} | ${p1s} | ${p2s} | ${s.result} | ${main} | \`chrome-verify/strict3/a/stations/station-${s.station}.json\` |`);
  }
  L.push("");
  L.push("## 每关结论");
  L.push("");
  L.push("| 站 | 关 | id | 进入锁定 | 初始读数 / 目标 | 步骤 | 实际动作 | 最小热区 | 边缘2px | 选项/输入 | 错拖不写进度 | 达标解锁 | 弹层 | 再来一次 | 刷新保持 | 溢出 | console | 文字 | bbox | 反馈遮挡 | 结果 | 严重度 | 证据 |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const lv of allLevels) {
    const e = lv.entry || {};
    const initial = ((e.currentReadout || "").replace(/\n/g, " ").slice(0, 34) || "—");
    const target = (e.missionTitle || e.targetText || "—").replace(/\n/g, " ").slice(0, 26);
    const hit = lv.hit && lv.hit.min ? `${lv.hit.min.w}×${lv.hit.min.h}` : "—";
    const edgeTxt = lv.edge ? (lv.edge.triggered ? "有效" : "无效") : "—";
    const modal = lv.modal ? (lv.modal.hasKicker && lv.modal.hasBadge && lv.modal.hasTitle && lv.modal.hasBody && lv.modal.hasNext ? "是" : "不完整") : "—";
    const replay = lv.replay ? (lv.replay.present ? (lv.replay.clicked && lv.replay.reopened && lv.replay.relocked ? (lv.replay.targetChanged ? "是" : "重开但目标未变") : "异常") : "无") : "—";
    const persisted = lv.persistence ? (lv.persistence.consistent && lv.persistence.cardAfter ? "是" : "否") : "—";
    const overflow = e.overflowPx != null ? `${e.overflowPx}px` : "—";
    const cons = lv.console ? (lv.console.errors.length ? `err ${lv.console.errors.length}` : (lv.console.warnings.length ? `warn ${lv.console.warnings.length}` : "无")) : "—";
    const textN = lv.text ? (lv.text.clips.length + lv.text.overlaps.length) : 0;
    const bboxN = lv.bbox ? lv.bbox.filter(b => b.bad.some(x => x === "NaN" || x === "zero-size")).length : 0;
    const occl = lv.occlusion ? (lv.occlusion.occluded ? "是" : `否(${lv.occlusion.visibleRatio})`) : "—";
    L.push(`| ${lv.station} | ${lv.no} | ${lv.level} | ${e.locked ? "是" : "否"} | ${initial} / ${target} | ${e.stepCount ?? "—"} | ${lv.actions ? lv.actions.executed : "—"} | ${hit} | ${edgeTxt} | ${e.choices ? e.choices.length : 0} | ${lv.mis ? (lv.mis.storageChanged ? "否" : "是") : "—"} | ${lv.unlock ? (lv.unlock.btnDisabled === false ? "是" : "否") : "—"} | ${modal} | ${replay} | ${persisted} | ${overflow} | ${cons} | ${textN} | ${bboxN} | ${occl} | ${lv.result} | ${lv.severity || "—"} | ${(lv.evidence || [])[0] || "—"} |`);
  }
  L.push("");
  L.push("## 问题清单（按严重度，同类合并并列出受影响关卡）");
  L.push("");
  for (const sev of ["P0", "P1", "P2", "P3"]) {
    const arr = issues.filter(i => i.severity === sev);
    L.push(`### ${sev}（${arr.length} 条 / 合并后 ${new Set(arr.map(i => i.type)).size} 类）`);
    L.push("");
    if (!arr.length) { L.push("无。"); L.push(""); continue; }
    const groups = new Map();
    for (const it of arr) {
      const key = it.type;
      if (!groups.has(key)) groups.set(key, { type: key, items: [] });
      groups.get(key).items.push(it);
    }
    let n = 0;
    for (const g of groups.values()) {
      n++;
      const levels = [...new Set(g.items.map(i => `站${i.station}-关${i.level || "—"}`))];
      const stationsAffected = [...new Set(g.items.map(i => i.station))];
      L.push(`${n}. **${g.type}**（${g.items.length} 处，涉及站 ${stationsAffected.join("、")}）`);
      L.push(`   - 文件：${stationsAffected.map(st => `\`${(fileOf(st) || {}).file || "?"}\``).join("、")}`);
      L.push(`   - 受影响关卡：${levels.join("、")}`);
      L.push(`   - 现象（示例）：${String(g.items[0].desc || "").slice(0, 500)}`);
      L.push(`   - 证据（示例）：${g.items[0].evidence ? "`" + g.items[0].evidence + "`" : "见对应站 JSON"}`);
      if (g.items.length > 1) L.push(`   - 其余证据：见各站 \`chrome-verify/strict3/a/stations/station-XX.json\` 的 issues 字段`);
    }
    L.push("");
  }
  L.push("## 第 6 章历史坑回归（A 类适用项）");
  L.push("");
  const lvAll = allLevels;
  const entryBad = lvAll.filter(l => l.entry && !l.entry.locked).length;
  const hitBad = lvAll.filter(l => l.hit && l.hit.min && l.hit.min.min < 44).length;
  const actBad = lvAll.filter(l => l.actions && (l.actions.executed > 3 || (l.actions.passed && l.actions.executed !== l.entry.stepCount))).length;
  const occlBad = lvAll.filter(l => l.occlusion && (l.occlusion.occluded || (l.occlusion.visibleRatio != null && l.occlusion.visibleRatio < 0.9))).length;
  L.push(`- 6.1 进入即达标：${entryBad ? `未通过（${entryBad} 关）` : "通过（0 关进入即达标）"}`);
  L.push(`- 6.2 热区过窄：${hitBad ? `未通过（${hitBad} 关 <44px）` : "通过（所有可拖元素 ≥44×44）"}`);
  L.push(`- 6.3 单关拖拽次数超标：${actBad ? `未通过（${actBad} 关）` : "通过（均 2–3 次且与步骤条一致）"}`);
  L.push(`- 6.4 反馈条被底栏压住：${occlBad ? `未通过（${occlBad} 关）` : "通过"}`);
  L.push(`- 6.5 文案未转义破坏弹层：${issues.some(i => /DOM 被未转义/.test(i.type)) ? "未通过" : "通过（未发现多余 <a>）"}`);
  L.push(`- 6.6 答对后重渲染反馈不可见：${occlBad ? `未通过（${occlBad} 关）` : "通过"}`);
  L.push(`- 6.7 图形坐标悬空错位：见每关 bbox 与截图，P1 项 ${issues.filter(i => i.severity === "P1" && /bbox/.test(i.type)).length} 条`);
  L.push("");
  L.push("## 整体判定");
  L.push("");
  L.push(`- 站点总数：${stations.length}/15；关卡总数：${allLevels.length}/104`);
  L.push(`- P0=${p0}，P1=${p1}，P2=${p2}`);
  L.push(`- 结论：**${overall}**（判定口径：指导文档第 8 章；任一站 P0/P1 即整体 FAIL）`);
  L.push("");
  fs.writeFileSync(path.join(OUT, "report.md"), L.join("\n"));
  console.log("report ->", path.join(OUT, "report.md"), overall, { p0, p1, p2 });
}

main().catch(e => { console.error("FATAL", e); try { chrome.kill("SIGKILL"); } catch {} process.exit(2); });
