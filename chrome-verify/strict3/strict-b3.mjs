import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, requireChrome, CHROME, isDir, isFile, skip } from "../_env.mjs";

/*
 * B 类严格验收器 v3（26–34 站）——只读冻结副本
 * 关键修正：每关三轮先做满 -> 点“完成这一关”-> 真实弹层 -> 再单独测“再来一次”
 * 禁止 input.value 赋值 / 合成拖拽事件；滑杆真实触摸 ≥3 档，图内控制点 ≥40px
 */
const FROZEN = path.join(ROOT, "chrome-verify/acceptance-11-34/frozen");
/* 冻结副本与配方是严格验收的固定输入，仓库里可能不存在（.gitignore 排除了它们）：
   缺失时明确 SKIP 并说明原因，绝不产出 PASS 结论。 */
if(!isDir(FROZEN)) skip("严格验收需要冻结副本目录 chrome-verify/acceptance-11-34/frozen/，当前仓库缺失",
  "该目录被 .gitignore 排除（chrome-verify/acceptance-11-34/frozen/）。\n" +
  "它应包含 11–34 站 HTML 的冻结副本，SHA256 见 chrome-verify/acceptance-11-34/frozen-manifest.json。\n" +
  "从保留过该目录的机器/分支复制回来后再跑本脚本。");
const LEGACY_RECIPES = path.join(ROOT, "chrome-verify/acceptance-11-34/legacy-recipes-draft.json");
if(!isFile(LEGACY_RECIPES)) skip("26–29 站验收配方 legacy-recipes-draft.json 不在仓库",
  "该文件被 .gitignore 排除（chrome-verify/acceptance-11-34/legacy-*）。\n" +
  "缺少它无法用配方驱动 26–29 站的真实触摸轮次，因此本次不判定 PASS/FAIL。");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/frozen-manifest.json"), "utf8"));
const RECIPES = JSON.parse(fs.readFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/legacy-recipes-draft.json"), "utf8"));
const STRICT_RECIPES = JSON.parse(fs.readFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/strict-recipes.json"), "utf8"));
const recipeOf = (st, lv) => RECIPES.find(r => r.station === st && r.level === lv);
const strictRecipeOf = (st, lv, round) => STRICT_RECIPES.find(r => r.station === st && r.level === lv && r.round === round);

const argOpt = (name, def) => { const h = process.argv.find(a => a.startsWith(`--${name}=`)); return h ? h.split("=").slice(1).join("=") : def; };
const STATIONS = argOpt("stations", "26,27,28,29,30,31,32,33,34").split(",").filter(Boolean).map(s => s.padStart(2, "0"));
const OUTROOT = path.resolve(ROOT, argOpt("out", "chrome-verify/strict3/b"));
const PORT = +argOpt("port", "9940");
const PROFILE = path.resolve(ROOT, argOpt("profile", `chrome-verify/.strictb3-${PORT}-${Date.now()}`));
const SCREENS = path.join(OUTROOT, "screens");
fs.mkdirSync(OUTROOT, { recursive: true });
fs.mkdirSync(SCREENS, { recursive: true });

const fileOf = no => MANIFEST.files.find(f => f.station === no);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VERSION = MANIFEST.version;

const chrome = spawn(requireChrome(), ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "--mute-audio", "about:blank"], { stdio: "ignore" });
async function http(u) { for (let i = 0; i < 100; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.events = []; this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } else if (m.method) this.events.push(m); }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 25000); }); }
}
let cdp;
const consoleErrors = [], consoleWarnings = [], consoleP3 = [];
async function ev(expr) { const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, userGesture: true }); if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || JSON.stringify(r.exceptionDetails).slice(0, 300) }; return r.result.value; }
const rel = absPath => path.relative(OUTROOT, absPath);
async function shot(name) { const abs = path.join(SCREENS, name + ".png"); try { const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); fs.writeFileSync(abs, Buffer.from(r.data, "base64")); return rel(abs); } catch (e) { return null; } }
const unlocked = async () => (await ev(`(()=>{const b=document.querySelector('#mainBtn');return !!b&&!b.disabled})()`)) === true;

async function setupPage() {
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function navigateFresh(file) {
  const url = "file://" + encodeURI(path.join(FROZEN, file)).replace(/#/g, "%23");
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 120; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await ev("localStorage.clear()");
  await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 120; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(450);
  consoleErrors.length = 0; consoleWarnings.length = 0; consoleP3.length = 0; cdp.events.length = 0;
}

/* ---------- 真实触摸 ---------- */
async function tSend(type, touchPoints) { try { await cdp.send("Input.dispatchTouchEvent", { type, touchPoints }); return true; } catch { return false; } }
async function touchDragPath(points, steps = 16, checkUnlock = false) {
  if (!points || !points.length) return false;
  await tSend("touchEnd", []);
  const p0 = points[0];
  if (!await tSend("touchStart", [{ x: p0.x, y: p0.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }])) return false;
  for (let seg = 1; seg < points.length; seg++) {
    const a = points[seg - 1], b = points[seg];
    for (let i = 1; i <= steps; i++) { const t = i / steps; if (!await tSend("touchMove", [{ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, id: 1, radiusX: 6, radiusY: 6, force: 1 }])) break; await sleep(12); if (checkUnlock && await unlocked()) { await tSend("touchEnd", []); return true; } }
  }
  await sleep(40); await tSend("touchEnd", []); await sleep(170);
  return checkUnlock ? await unlocked() : false;
}
async function tapSelector(sel) {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();if(b.width<1||b.height<1)return null;return{x:b.left+b.width/2,y:b.top+b.height/2,text:(el.innerText||'').trim().slice(0,40)};})()`);
  if (!r || r.__error) return null;
  await tSend("touchEnd", []);
  await tSend("touchStart", [{ x: r.x, y: r.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }]);
  await sleep(45); await tSend("touchEnd", []); await sleep(180);
  return r;
}
function xOfValue(info, v) { return info.l + 9 + (v - info.min) / (info.max - info.min || 1) * (info.w - 18); }
async function rangeInfo(sel) {
  return await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();return{l:b.left,t:b.top,w:b.width,h:b.height,min:+el.min,max:+el.max,step:+el.step,v:+el.value,value:+el.value};})()`);
}
async function setRangeTouch(sel, value) {
  const info = await rangeInfo(sel);
  if (!info || info.__error || info.w < 5) return false;
  const y = info.t + info.h / 2;
  await touchDragPath([{ x: xOfValue(info, info.v), y }, { x: xOfValue(info, value), y }], 14);
  return true;
}
async function scanRangeTouch(sel) {
  const info = await rangeInfo(sel);
  if (!info || info.__error || info.w < 5) return false;
  const y = info.t + info.h / 2, N = 36;
  const pts = [{ x: xOfValue(info, info.v), y }];
  for (let i = 0; i <= N; i++) pts.push({ x: xOfValue(info, info.min + (info.max - info.min) * i / N), y });
  for (let i = 0; i <= N; i++) pts.push({ x: xOfValue(info, info.max - (info.max - info.min) * i / N), y });
  return await touchDragPath(pts, 2, true);
}
async function vbPoint(svgSel, x, y) { return await ev(`(()=>{const svg=document.querySelector(${JSON.stringify(svgSel)});if(!svg)return null;svg.scrollIntoView({block:'center'});const p=svg.createSVGPoint();p.x=${+x};p.y=${+y};const s=p.matrixTransform(svg.getScreenCTM());return{x:s.x,y:s.y};})()`); }
async function handlePoint(svgSel) { return await ev(`(()=>{const svg=document.querySelector(${JSON.stringify(svgSel)});if(!svg)return null;const c=svg.querySelector('circle');if(!c)return null;const b=c.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2};})()`); }
async function svgPoint(svgSel) { return await ev(`(()=>{const svg=document.querySelector(${JSON.stringify(svgSel)});if(!svg)return null;const b=svg.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height};})()`); }

/* ---------- 取数 ---------- */
async function readoutText() { return await ev(`(()=>{
  const parts=[...document.querySelectorAll('#stageInner .readouts')].map(e=>(e.innerText||'').replace(/\\n/g,' ').trim()).filter(Boolean);
  if(parts.length) return parts.join(' | ');
  const alt=[...document.querySelectorAll('#stageInner .chip,#stageInner .val,#stageInner .badge2')].map(e=>(e.innerText||'').trim()).filter(Boolean);
  if(alt.length) return alt.join(' | ');
  return (document.querySelector('#stageInner')?.innerText||'').replace(/\\n/g,' ').trim().slice(0,300);
})()`); }
async function controlsInfo() { return await ev(`(()=>({
  ranges:[...document.querySelectorAll('#stageInner input[type=range]')].map(el=>{const b=el.getBoundingClientRect();return{id:el.id,min:+el.min,max:+el.max,step:+el.step,value:+el.value,w:b.width,l:b.left,t:b.top,h:b.height};}),
  segs:[...document.querySelectorAll('#stageInner .seg')].map(s=>({text:(s.innerText||'').trim(),on:s.classList.contains('on')})),
  svg:!!document.querySelector('#stageInner svg'),
  goal:(document.querySelector('.goal')?.innerText||'').trim(),
  readout:(()=>{const r=[...document.querySelectorAll('#stageInner .readouts')].map(e=>(e.innerText||'').replace(/\\n/g,' ').trim()).filter(Boolean);return r.join(' | ');})()
}))()`); }
async function screenState() { return await ev(`(()=>{const q=s=>document.querySelector(s);const btn=q('#mainBtn'),fb=q('#feedback'),stage=q('.stage');
  return {btnDisabled:btn?!!btn.disabled:null,btnText:btn?(btn.innerText||'').trim():'',
    feedback:fb?(fb.innerText||'').trim():'',feedbackGood:fb?fb.classList.contains('good'):false,
    hasOverlay:!!q('#overlay.show'), rounds:document.querySelectorAll('.rounds i').length,
    roundNow:(()=>{const a=[...document.querySelectorAll('.rounds i')];return a.findIndex(x=>x.classList.contains('now'));})(),
    round:window.__mathStation?.state?.round, level:window.__mathStation?.state?.current,
    completed:window.__mathStation?.state?.completed?.size,
    scrollW:document.scrollingElement.scrollWidth, innerW:window.innerWidth,
    progress:(q('.progress-label')?.textContent||'').trim(), doneCards:document.querySelectorAll('.station.done').length,
    whyBlockText:(q('.why-block')?.innerText||'').trim(), whyAgainText:(q('.why-again')?.innerText||'').trim()};})()`); }
async function feedbackVisibility() { return await ev(`(()=>{const fb=document.querySelector('#feedback');if(!fb)return null;
  const r=fb.getBoundingClientRect(), sc=document.querySelector('.level-scroll'), ab=document.querySelector('.actionbar');
  const sr=sc?sc.getBoundingClientRect():{left:0,top:0,right:innerWidth,bottom:innerHeight};
  const ar=ab?ab.getBoundingClientRect():{top:innerHeight};
  const clip={l:Math.max(0,sr.left),t:Math.max(0,sr.top),r:Math.min(innerWidth,sr.right),b:Math.min(innerHeight,sr.bottom,ar.top)};
  const ix=Math.max(0,Math.min(r.right,clip.r)-Math.max(r.left,clip.l));
  const iy=Math.max(0,Math.min(r.bottom,clip.b)-Math.max(r.top,clip.t));
  const area=Math.max(1,r.width*r.height);
  return {ratio:+((ix*iy)/area).toFixed(3), fbTop:+r.top.toFixed(1),fbBottom:+r.bottom.toFixed(1), actionTop:+ar.top.toFixed(1), occluded:!!(r.bottom>ar.top+1), rect:{l:+r.left.toFixed(1),t:+r.top.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}};})()`); }
async function homeCounts() { return await ev(`(()=>{const q=s=>document.querySelector(s);return{stations:document.querySelectorAll('.station').length,done:document.querySelectorAll('.station.done').length,progressLabel:(q('.progress-label')?.textContent||'').trim()};})()`); }
async function overflowCheck() { return await ev(`(()=>{const de=document.scrollingElement;return{scrollW:de.scrollWidth,clientW:de.clientWidth,innerW:innerWidth,bodyW:document.body.scrollWidth,overflowPx:Math.max(0,de.scrollWidth-de.clientWidth)};})()`); }
async function textAudit() { return await ev(`(()=>{
  const sels=['.mission h2','.mission p','#feedback','.why-block','.goal','.readouts','#mainBtn','.completion h2','.completion .comp-body','.takeaway p','.modal-why p'];
  const out={clips:[],overlaps:[]};
  const inter=(a,b)=>({l:Math.max(a.l,b.l),t:Math.max(a.t,b.t),r:Math.min(a.r,b.r),b:Math.min(a.b,b.b)});
  const vis=el=>{
    const r=el.getBoundingClientRect();
    let v={l:r.left,t:r.top,r:r.right,b:r.bottom};
    v=inter(v,{l:0,t:0,r:innerWidth,b:innerHeight});
    const sc=el.closest('.level-scroll');
    if(sc){const s=sc.getBoundingClientRect();v=inter(v,{l:s.left,t:s.top,r:s.right,b:s.bottom});
      const ab=document.querySelector('.actionbar');if(ab){const a=ab.getBoundingClientRect();v.b=Math.min(v.b,a.top);}}
    return {l:v.l,t:v.t,r:v.r,b:v.b,w:Math.max(0,v.r-v.l),h:Math.max(0,v.b-v.t)};
  };
  const rects=[];
  for(const sel of sels){for(const el of document.querySelectorAll(sel)){
    const r=el.getBoundingClientRect();if(r.width<1||r.height<1)continue;
    const cs=getComputedStyle(el);
    if((el.scrollWidth>el.clientWidth+1&&cs.overflowX==='hidden')||(el.scrollHeight>el.clientHeight+1&&cs.overflowY==='hidden'))
      out.clips.push({sel,text:(el.innerText||'').slice(0,50),sw:el.scrollWidth,cw:el.clientWidth,sh:el.scrollHeight,ch:el.clientHeight});
    const v=vis(el);if(v.w<1||v.h<1)continue;
    rects.push({sel,v,area:v.w*v.h,text:(el.innerText||'').slice(0,36)});
  }}
  for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){
    if(rects[i].sel===rects[j].sel)continue;
    const a=rects[i].v,b=rects[j].v;
    const ix=Math.max(0,Math.min(a.r,b.r)-Math.max(a.l,b.l));
    const iy=Math.max(0,Math.min(a.b,b.b)-Math.max(a.t,b.t));
    if(!ix||!iy)continue;
    const ov=ix*iy, minA=Math.min(rects[i].area,rects[j].area);
    if(ov/minA>0.25)out.overlaps.push({a:rects[i].sel,b:rects[j].sel,ratio:+(ov/minA).toFixed(2)});
  }
  return out;})()`); }
async function modalAudit() { return await ev(`(()=>{const c=document.querySelector('#overlay .completion');if(!c)return null;
  const r=c.getBoundingClientRect();
  const blocks=[...c.children].map(el=>{const b=el.getBoundingClientRect();return{cls:String(el.className||el.tagName).slice(0,26),r:b,area:b.width*b.height,text:(el.innerText||'').trim().slice(0,30)};}).filter(x=>x.area>0);
  const overlaps=[];
  for(let i=0;i<blocks.length;i++)for(let j=i+1;j<blocks.length;j++){
    const a=blocks[i].r,b=blocks[j].r;
    const ix=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left));
    const iy=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
    if(!ix||!iy)continue;const ov=ix*iy,minA=Math.min(blocks[i].area,blocks[j].area);
    if(ov/minA>0.25)overlaps.push({a:blocks[i].cls,b:blocks[j].cls,ratio:+(ov/minA).toFixed(2)});
  }
  const btns=[...c.querySelectorAll('button')];
  return {present:true,text:(c.innerText||'').trim(),
    hasKicker:!!c.querySelector('.comp-kicker'),hasBadge:!!c.querySelector('.comp-badge'),hasTitle:!!c.querySelector('h2'),
    hasBody:!!c.querySelector('.comp-body'),takeawayLabel:(c.querySelector('.takeaway span')?.textContent||'').trim(),
    hasTakeaway:!!c.querySelector('.takeaway p'),hasNext:!!c.querySelector('#compNext'),
    hasWhy:(c.innerText||'').includes('这说明什么'),whyText:(c.querySelector('.modal-why')?.innerText||'').trim(),
    hasAgain:btns.some(b=>/换个数字再来一次|再玩一次/.test(b.textContent||'')),
    againText:(btns.map(b=>(b.textContent||'').trim()).filter(t=>/换个数字再来一次|再玩一次/.test(t))[0]||''),
    anchors:c.querySelectorAll('a').length, buttons:btns.map(b=>({id:b.id,text:(b.textContent||'').trim()})),
    rect:{l:+r.left.toFixed(1),t:+r.top.toFixed(1),r:+r.right.toFixed(1),b:+r.bottom.toFixed(1)},
    fits:(r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1),
    scrollH:c.scrollHeight,clientH:c.clientHeight,overlaps};})()`); }

/* ---------- 探针：真实拖一次，证明读数变化且记录像素 ---------- */
async function probeControl(reverse = false) {
  const info = await controlsInfo();
  const before = await readoutText();
  let start = null, end = null, kind = null;
  if (info.ranges && info.ranges.length) {
    kind = "range";
    const rid = info.ranges[0].id;
    const rv = await rangeInfo('#' + rid); // 先滚入视口，触摸坐标才有效
    const r = (rv && !rv.__error) ? rv : info.ranges[0];
    const xof = v => xOfValue(r, v);
    const y = r.t + r.h / 2;
    const pxu = (r.w - 18) / (r.max - r.min || 1);
    const v = r.value;
    const downRoom = Math.abs(xof(v) - xof(r.min));
    const upRoom = Math.abs(xof(r.max) - xof(v));
    let dirs = downRoom >= upRoom ? [-1, 1] : [1, -1];
    if (reverse) dirs = dirs.slice().reverse();
    const origStart = { x: xof(v), y };
    const need = 2 * (r.step || 0);
    const readCur = async () => await ev(`(()=>{const el=document.querySelector(${JSON.stringify('#' + rid)});if(!el)return null;const b=el.getBoundingClientRect();return{l:b.left,t:b.top,w:b.width,h:b.height,min:+el.min,max:+el.max,step:+el.step,v:+el.value};})()`);
    let lastEnd = origStart, lastAfter = before, lastSolved = false;
    for (const dir of dirs) {
      let px = reverse ? 6 : 12;
      let moved = false;
      for (let it = 0; it < 14; it++) {
        const cur = await readCur();
        if (!cur || cur.__error) break;
        const sx = xOfValue(cur, cur.v);
        const roomPx = dir < 0 ? (sx - xOfValue(cur, cur.min)) : (xOfValue(cur, cur.max) - sx);
        if (roomPx < 4) break;
        const usePx = Math.min(px, roomPx);
        const en = { x: sx + dir * usePx, y };
        await touchDragPath([{ x: sx, y }, en], 12);
        const cur2 = await readCur();
        const a = await readoutText();
        const sol = await unlocked();
        lastEnd = en; lastAfter = a; lastSolved = sol;
        if (sol) return { kind, start: origStart, end: en, dist: Math.round(Math.hypot(en.x - origStart.x, en.y - origStart.y)), before, after: a, changed: a !== before, solved: true, debug: { dir, px: usePx, iter: it, v, v2: cur2 && cur2.v, need } };
        if (a !== before) {
          moved = true;
          if (Math.abs((cur2 ? cur2.v : v) - v) >= need - (r.step || 0) / 2 - 1e-9)
            return { kind, start: origStart, end: en, dist: Math.round(Math.hypot(en.x - origStart.x, en.y - origStart.y)), before, after: a, changed: true, solved: false, debug: { dir, px: usePx, iter: it, v, v2: cur2 && cur2.v, need, steps: cur2 ? (Math.abs(cur2.v - v) / (r.step || 1)) : null } };
        }
        if (!moved && it >= 2) px = Math.max(18, (r.step || 0) * (pxu || 1) * 1.2); // 粗档位需更大位移
        if (a === before) px = Math.max(px * 1.5, (r.step || 0) * (pxu || 1) * 1.2, 12);
      }
    }
    return { kind, start: origStart, end: lastEnd, dist: Math.round(Math.hypot(lastEnd.x - origStart.x, lastEnd.y - origStart.y)), before, after: lastAfter, changed: false, solved: lastSolved, debug: { need, v } };
  } else if (info.svg && !(info.segs && info.segs.length)) {
    kind = "svg";
    const p = await svgPoint('#stageInner svg');
    if (p && !p.__error) {
      const dirx = reverse ? 1 : -1;
      start = { x: p.x, y: p.y }; end = { x: p.x + dirx * 36, y: p.y };
      await touchDragPath([start, end], 14);
    }
  } else {
    // 只有分段按钮/卡片：没有可拖控件，control 用 entry 截图
    kind = "seg-skip";
    return { kind, skipped: true, start: null, end: null, dist: null, before, after: before, changed: true, solved: false };
  }
  const after = await readoutText();
  const solved = await unlocked();
  const dist = (start && end) ? Math.round(Math.hypot(end.x - start.x, end.y - start.y)) : null;
  return { kind, start, end, dist, before, after, changed: before !== after, solved };
}

/* ---------- 解题（真实触摸） ---------- */
async function solveRound(no, levelId, round, isLegacy) {
  const log = [], before = await readoutText();
  let ok = false;
  if (isLegacy) {
    const recipe = recipeOf(no, levelId) || { controls: [] };
    for (const c of (recipe.controls || [])) {
      if (await unlocked()) break;
      if (c.kind === "range") { const val = (c.value != null) ? +c.value : (await ev(`(()=>{const el=document.querySelector(${JSON.stringify(c.selector)});return el?+el.max:null})()`)); await setRangeTouch(c.selector, val); log.push({ kind: "range", sel: c.selector, val }); }
      else if (c.kind === "seg" || c.kind === "tap") { await tapSelector(c.selector); log.push({ kind: c.kind, sel: c.selector }); }
      else if (c.kind === "svgdrag") {
        const svgSel = c.selector || "#lab";
        for (const [vx, vy] of (recipe.dragTargets || [])) { if (await unlocked()) break; const from = await handlePoint(svgSel), to = await vbPoint(svgSel, vx, vy); if (!from || !to || from.__error || to.__error) continue; await touchDragPath([from, to], 18); log.push({ kind: "svgdrag", vb: [vx, vy] }); }
      }
    }
    if (!(await unlocked())) { const ctrl = await controlsInfo(); for (const r of (ctrl.ranges || [])) { if (await unlocked()) break; await scanRangeTouch('#' + r.id); } }
    ok = await unlocked();
    return { ok, before, after: await readoutText(), log };
  }
  // 30–34
  const sr = strictRecipeOf(no, levelId, round);
  if (sr) {
    for (const st of (sr.steps || [])) {
      if (await unlocked()) break;
      if (st.kind === "range") { await setRangeTouch(st.selector, +st.value); log.push({ kind: "recipe-range", sel: st.selector, val: st.value }); }
      else if (st.kind === "seg" || st.kind === "tap") { await tapSelector(st.selector); log.push({ kind: "recipe-seg", sel: st.selector }); }
    }
    await sleep(200);
    ok = await unlocked();
    log.push({ kind: "recipe", station: no, level: levelId, round, ok });
    return { ok, before, after: await readoutText(), log };
  }
  const ctrl0 = await controlsInfo();
  const ranges0 = ctrl0.ranges || [];
  log.push({ kind: "ctrl0", ranges: ranges0.map(r => r.id), segs: (ctrl0.segs || []).length, goal: (ctrl0.goal || "").slice(0, 80) });
  // seg + 多滑块：先按 goal 数字设滑块，再点 seg
  if ((ctrl0.segs || []).length && ranges0.length >= 2) {
    const nums = (ctrl0.goal.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(v => v >= 0);
    if (nums.length >= ranges0.length) {
      for (let i = 0; i < ranges0.length; i++) await setRangeTouch('#' + ranges0[i].id, Math.min(nums[i], ranges0[i].max));
      await sleep(150);
      log.push({ kind: "range-first", vals: nums.slice(0, ranges0.length), unlocked: await unlocked() });
    }
  }
  if ((ctrl0.segs || []).length && !(await unlocked())) {
    const n = ctrl0.segs.length;
    const seqs = [[]]; for (let i = 0; i < n; i++) seqs.push([i]); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) seqs.push([i, j]);
    for (const seq of seqs) {
      for (const idx of seq) { const r = await ev(`(()=>{const el=document.querySelectorAll('#stageInner .seg')[${idx}];if(!el)return null;const b=el.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2};})()`); if (r && !r.__error) { await tSend("touchEnd", []); await tSend("touchStart", [{ x: r.x, y: r.y, id: 1 }]); await sleep(30); await tSend("touchEnd", []); await sleep(120); } }
      log.push({ kind: "seg", seq }); if (await unlocked()) { ok = true; break; }
    }
  }
  const ctrl = await controlsInfo();
  const ranges = ctrl.ranges || [];
  if (!ok && ranges.length) {
    if (ranges.length === 1) { ok = await scanRangeTouch('#' + ranges[0].id); log.push({ kind: "range-scan", id: ranges[0].id, ok }); }
    else {
      const ids = ranges.map(r => r.id);
      for (const id of ids) { if (await unlocked()) break; if (await scanRangeTouch('#' + id)) { ok = true; log.push({ kind: "range-scan", id, ok: true }); } }
      if (!ok) {
        const nums = (ctrl.goal.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(v => v >= 0);
        const targetVals = nums.slice(0, ids.length);
        if (targetVals.length === ids.length) {
          for (let i = 0; i < ids.length; i++) await setRangeTouch('#' + ids[i], Math.min(targetVals[i], ranges[i].max));
          await sleep(200); ok = await unlocked(); log.push({ kind: "range-goal", vals: targetVals, ok });
        }
        if (!ok && ids.length >= 2) {
          const r1 = ranges[1];
          for (let k = 0; k <= 8 && !ok; k++) {
            const v1 = r1.min + (r1.max - r1.min) * k / 8;
            await setRangeTouch('#' + ids[1], v1);
            if (await scanRangeTouch('#' + ids[0])) { ok = true; log.push({ kind: "range-fan", fixed: [ids[1], v1], scan: ids[0], ok }); }
          }
        }
      }
    }
  }
  if (!ok) {
    const svg = await ev(`document.querySelector('#stageInner svg')?'#stageInner svg':null`);
    if (svg) {
      const from = await handlePoint(svg);
      if (from && !from.__error) {
        const vb = await ev(`(()=>{const s=document.querySelector('#stageInner svg');const vb=s.viewBox.baseVal;return{w:vb.width,h:vb.height};})()`);
        const W = vb && vb.w ? vb.w : 300, H = vb && vb.h ? vb.h : 200;
        for (const [gx, gy] of [[0.1, 0.5], [0.5, 0.5], [0.9, 0.5], [0.5, 0.2], [0.5, 0.8], [0.3, 0.5], [0.7, 0.5], [0.95, 0.5], [0.05, 0.5]]) {
          const to = await vbPoint(svg, W * gx, H * gy);
          if (!to || to.__error) continue;
          await touchDragPath([from, to], 18, true);
          if (await unlocked()) { ok = true; log.push({ kind: "svgdrag", grid: [gx, gy], ok }); break; }
        }
      }
    }
  }
  const after = await readoutText();
  return { ok, before, after, log };
}

/* ---------- 再来一次（完成流程之后） ---------- */
async function testAgainAfterModal(prev) {
  const present = await ev(`!!document.querySelector('#compAgain')`);
  if (!present) return { present: false, clicked: false, note: "弹层无 #compAgain" };
  const text = await ev(`(document.querySelector('#compAgain')?.textContent||'').trim()`);
  const completedBefore = await ev(`window.__mathStation?.state?.completed?.size`);
  await tapSelector('#compAgain');
  await sleep(800);
  const after = await ev(`(()=>{const q=window.__mathStation;return{round:q.state.round,completed:q.state.completed.size,goal:(document.querySelector('.goal')?.innerText||'').trim(),read:(()=>{const r=[...document.querySelectorAll('#stageInner .readouts')].map(e=>(e.innerText||'').replace(/\\n/g,' ').trim());return r.join(' | ');})(),btnDisabled:(()=>{const b=document.querySelector('#mainBtn');return b?!!b.disabled:null})()};})()`);
  const before = { round: null, completed: completedBefore, goal: (prev && prev.goal) || "", read: (prev && prev.read) || "" };
  return { present: true, clicked: true, text, before, after, goalChanged: before.goal !== after.goal, readChanged: before.read !== after.read, relocked: after.btnDisabled === true, progressKept: after.completed >= before.completed, modalGone: !(await ev(`!!document.querySelector('#overlay.show')`)) };
}

/* ---------- 单站 ---------- */
async function verifyStation(no) {
  const f = fileOf(no);
  cdp.events.length = 0; consoleErrors.length = 0; consoleWarnings.length = 0; consoleP3.length = 0;
  const result = { station: no, file: f.file, sha256: f.sha256, version: VERSION, type: "B", viewport: "375x667@2", browser: CHROME, testedAt: new Date().toISOString(), levels: [], issues: [], result: "PASS", home: null, progress: null, console: null };
  const add = (sev, type, level, round, desc, evidence) => result.issues.push({ severity: sev, type, level, round, desc, evidence: evidence || null });
  const isLegacy = ["26", "27", "28", "29"].includes(no);

  await navigateFresh(f.file);
  const homeEntry = await homeCounts();
  const homeShot = await shot(`${no}-home`);
  if (homeEntry.stations !== 5) add("P1", "首页关卡数非5", null, null, JSON.stringify(homeEntry), homeShot);
  result.home = { ...homeEntry, screenshot: homeShot };

  const ids = await ev("window.__mathStation.levels");
  for (let li = 0; li < ids.length; li++) {
    const id = ids[li], no2 = String(li + 1).padStart(2, "0");
    // 从首页真实点击关卡卡片进入
    await ev(`(()=>{const m=document.querySelector('#modalRoot');if(m)m.innerHTML='';window.__mathStation.renderHome();})()`); await sleep(150);
    await tapSelector(`.station[data-id="${id}"]`); await sleep(400);
    const levelRec = { level: li + 1, no: no2, id, rounds: [], modal: null, again: null, result: "PASS" };
    const missionTop = await ev(`(()=>{const m=document.querySelector('.mission-top');return m?{children:m.children.length,anchors:m.querySelectorAll('a').length,tag:(m.querySelector('.kicker')?.textContent||'').trim(),html:m.innerHTML.slice(0,240)}:null;})()`);
    levelRec.missionTop = missionTop;
    if (!missionTop || missionTop.children !== 2 || missionTop.anchors > 0) add("P0", "mission-top 结构异常", li + 1, null, JSON.stringify(missionTop), null);
    if (no === "33" && levelRec.id === "growdecay") {
      if (!missionTop || !/0\s*<\s*a\s*<\s*1/.test(missionTop.tag || "")) add("P1", "33站 tag 未显示 0<a<1", li + 1, null, JSON.stringify(missionTop), null);
    }
    const totalRounds = isLegacy ? 1 : 3;
    const dots0 = await ev(`document.querySelectorAll('.rounds i').length`);
    if (dots0 !== totalRounds) add("P1", "轮次圆点数不符", li + 1, null, `圆点 ${dots0}，应有 ${totalRounds}`, homeShot);
    if (isLegacy && totalRounds !== 3) add("P1", "每关轮次数非3（B1）", li + 1, null, `实际 ${totalRounds} 轮，指导 5.2 B1 要求每关 3 轮`, homeShot);

    let allSolved = true;
    for (let rr = 0; rr < totalRounds; rr++) {
      const rn = String(rr + 1).padStart(2, "0");
      const entry = await screenState();
      const entryRead = await readoutText();
      const ctrl = await controlsInfo();
      const entryShot = await shot(`${no}-L${no2}R${rn}-entry`);
      if (entry.btnDisabled !== true) add("P0", "进入即达标", li + 1, rr + 1, `btnDisabled=${entry.btnDisabled} feedback=${entry.feedback}`, entryShot);
      if (entry.feedbackGood || /明白了|答对|正确/.test(entry.feedback)) add("P0", "进入即已答对", li + 1, rr + 1, entry.feedback, entryShot);
      if (entry.round !== rr) add("P1", "轮次未按序前进", li + 1, rr + 1, `state.round=${entry.round}`, entryShot);
      if (entry.hasOverlay) add("P0", "进入即有弹层", li + 1, rr + 1, "overlay.show", entryShot);

      // 未作答不能前进
      let noAdvance = null;
      if (entry.btnDisabled === true) {
        const rb = entry.round;
        await tapSelector('#mainBtn'); await sleep(250);
        const ra = await ev('window.__mathStation?.state?.round');
        const ov = await ev(`!!document.querySelector('#overlay.show')`);
        noAdvance = { roundBefore: rb, roundAfter: ra, overlay: ov };
        if (ra !== rb || ov) add("P0", "未作答可前进", li + 1, rr + 1, JSON.stringify(noAdvance), null);
      }

      // 探针真实拖动（滑杆≥3档 / 图内≥40px），再拍 control
      let probe = null, controlShot = null;
      let needReset = false;
      try { probe = await probeControl(); } catch (e) { probe = { error: String(e.message).slice(0, 160) }; }
      controlShot = await shot(`${no}-L${no2}R${rn}-control`);
      if (probe && !probe.error) {
        if (!probe.changed) add("P1", "拖动未改变读数", li + 1, rr + 1, JSON.stringify(probe).slice(0, 260), controlShot);
        if (probe.solved) needReset = true;
      }
      if (needReset) {
        // 探针意外解出：重开关卡并重做前序轮，确保 control 是解出前调参态
        add("P3", "探针方向命中目标（已重做）", li + 1, rr + 1, "probe.solved=true", controlShot);
        await ev(`window.__mathStation.openLevel(${JSON.stringify(id)})`); await sleep(300);
        for (let k = 0; k < rr; k++) {
          const tmp = await solveRound(no, id, k + 1, isLegacy);
          if (!tmp.ok) { add("P0", "重做前序轮失败", li + 1, k + 1, JSON.stringify(tmp.log).slice(0, 200), null); break; }
          await tapSelector('#mainBtn'); await sleep(350);
        }
        probe = await probeControl(true);
        controlShot = await shot(`${no}-L${no2}R${rn}-control`);
        if (probe && !probe.changed) add("P1", "拖动未改变读数", li + 1, rr + 1, JSON.stringify(probe).slice(0, 260), controlShot);
      }

      // 解题
      let solve;
      try { solve = await solveRound(no, id, rr + 1, isLegacy); }
      catch (e) { solve = { ok: false, before: await readoutText(), after: await readoutText(), log: [{ error: String(e.message).slice(0, 200) }] }; }
      await sleep(450);
      const solvedState = await screenState();
      const solvedShot = await shot(`${no}-L${no2}R${rn}-solved`);
      const actuallySolved = solve.ok && solvedState.btnDisabled === false;
      if (!actuallySolved) add("P0", "本轮未解出", li + 1, rr + 1, `solve.ok=${solve.ok} btnDisabled=${solvedState.btnDisabled} log=${JSON.stringify(solve.log).slice(0, 220)}`, solvedShot);
      let fbVis = null;
      if (actuallySolved) {
        if (!solvedState.feedbackGood || !/明白了|答对|正确|对了/.test(solvedState.feedback)) add("P1", "答对反馈异常", li + 1, rr + 1, `good=${solvedState.feedbackGood} text=${solvedState.feedback.slice(0, 100)}`, solvedShot);
        fbVis = await feedbackVisibility();
        if (fbVis && fbVis.ratio < 0.9) add("P1", "答对反馈不在可视区", li + 1, rr + 1, JSON.stringify(fbVis), solvedShot);
        if (!isLegacy && !/这说明什么/.test(solvedState.whyBlockText)) add("P1", "缺「这说明什么」文案", li + 1, rr + 1, `whyBlockText=${solvedState.whyBlockText.slice(0, 120)}`, solvedShot);
      }
      const ovf = await overflowCheck();
      if (ovf.overflowPx > 1) add("P1", "横向溢出", li + 1, rr + 1, JSON.stringify(ovf), solvedShot);
      const ta = await textAudit();
      if (ta.clips.length) add("P1", "文字截断", li + 1, rr + 1, JSON.stringify(ta.clips).slice(0, 240), solvedShot);
      if (ta.overlaps.length) add("P1", "文字重叠", li + 1, rr + 1, JSON.stringify(ta.overlaps).slice(0, 240), solvedShot);

      levelRec.rounds.push({
        round: rr + 1, entryRead, goal: ctrl.goal, entryLocked: entry.btnDisabled === true,
        rangeCount: ctrl.ranges.length, segCount: ctrl.segs.length, roundsDots: entry.rounds,
        noAdvance, probe, controlShot, solved: actuallySolved, solveLog: solve.log,
        readoutBeforeSolve: solve.before, readoutAfterSolve: solve.after,
        feedback: solvedState.feedback, feedbackGood: solvedState.feedbackGood,
        whyBlockText: solvedState.whyBlockText, whyAgainText: solvedState.whyAgainText,
        feedbackVisible: fbVis, overflow: ovf, textAudit: ta, evidence: [entryShot, controlShot, solvedShot].filter(Boolean)
      });

      if (!actuallySolved) { allSolved = false; break; }
      if (rr < totalRounds - 1) {
        const btnTxt = solvedState.btnText;
        if (!/继续/.test(btnTxt)) add("P1", "非末轮按钮文案异常", li + 1, rr + 1, btnTxt, solvedShot);
        await tapSelector('#mainBtn'); await sleep(450);
      }
    }
    if (!allSolved) { levelRec.result = "FAIL"; result.levels.push(levelRec); continue; }

    // 末轮：确认“完成这一关”后点它 -> 真实弹层
    const preModal = await screenState();
    if (!/完成这一关/.test(preModal.btnText)) add("P1", "末轮按钮非“完成这一关”", li + 1, totalRounds, preModal.btnText, null);
    await tapSelector('#mainBtn');
    await sleep(700); // 等弹层 + MutationObserver 插入 modal-why/compAgain
    const modal = await modalAudit();
    const modalShot = await shot(`${no}-L${no2}-modal`);
    if (!modal) add("P0", "完成弹层未出现", li + 1, null, "no #overlay .completion", modalShot);
    else {
      levelRec.modal = { ...modal, screenshot: modalShot };
      if (!modal.hasKicker || !modal.hasBadge || !modal.hasTitle || !modal.hasBody || !modal.hasNext) add("P0", "弹层结构缺失", li + 1, null, JSON.stringify({ k: modal.hasKicker, b: modal.hasBadge, t: modal.hasTitle, body: modal.hasBody, n: modal.hasNext }), modalShot);
      if (!modal.fits) add("P1", "弹层超出视口", li + 1, null, JSON.stringify(modal.rect), modalShot);
      if (modal.overlaps.length) add("P1", "弹层元素重叠", li + 1, null, JSON.stringify(modal.overlaps), modalShot);
      if (no === "33" && modal.anchors > 0) add("P0", "33站弹层含<a>", li + 1, null, `anchors=${modal.anchors}`, modalShot);
      if (modal.scrollH > modal.clientH + 1) { /* 需内部滚动，记录 */ }
      if (!isLegacy) {
        if (!modal.hasWhy) add("P1", "弹层缺“这说明什么”", li + 1, null, modal.text.slice(0, 120), modalShot);
        if (!modal.hasAgain) add("P1", "弹层缺“再来一次”", li + 1, null, JSON.stringify(modal.buttons), modalShot);
      } else {
        if (!modal.hasWhy) add("P2", "26–29旧结构弹层无“这说明什么”", li + 1, null, `takeaway=${modal.takeawayLabel}`, modalShot);
        if (!modal.hasAgain) add("P2", "26–29旧结构弹层无“再来一次”", li + 1, null, JSON.stringify(modal.buttons), modalShot);
      }
    }

    // 完成流程走完后，单独测“再来一次”
    if (modal) {
      const firstR = levelRec.rounds[0];
      const again = await testAgainAfterModal({ goal: firstR.goal, read: firstR.entryRead });
      const againShot = await shot(`${no}-L${no2}-again`);
      levelRec.again = { ...again, screenshot: againShot };
      if (again.present) {
        if (!again.clicked) add("P1", "再来一次点击无效", li + 1, null, JSON.stringify(again), againShot);
        if (!again.relocked) add("P1", "再来一次后按钮未重新锁定", li + 1, null, JSON.stringify(again), againShot);
        if (!again.progressKept) add("P0", "再来一次抹掉进度", li + 1, null, JSON.stringify(again), againShot);
        if (!again.modalGone) add("P1", "再来一次后弹层未关闭", li + 1, null, JSON.stringify(again), againShot);
        if (!isLegacy && /换个数字再来一次/.test(again.text || "") && !again.goalChanged && !again.readChanged) add("P1", "换个数字后目标/读数未变化", li + 1, null, JSON.stringify({ text: again.text, before: again.before, after: again.after }), againShot);
      } else if (!isLegacy) {
        add("P1", "弹层无 #compAgain", li + 1, null, again.note, modalShot);
      }
      // 26–29 旧结构无“再来一次”已在弹层 P2 中记录，此处不重复
      // 回首页（先清掉弹层 DOM，避免遮挡下一关）
      await ev(`(()=>{const m=document.querySelector('#modalRoot');if(m)m.innerHTML='';window.__mathStation.renderHome();})()`);
      await sleep(300);
    }
    levelRec.result = levelRec.rounds.every(r => r.solved && r.entryLocked) ? "PASS" : "FAIL";
    result.levels.push(levelRec);
  }

  // 首页 5/5 + 真刷新
  await ev("window.__mathStation.renderHome()"); await sleep(200);
  const beforeReload = await homeCounts();
  await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 120; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(450);
  const afterReload = await homeCounts();
  const reloadShot = await shot(`${no}-home-reload`);
  result.progress = { beforeReload, afterReload, kept: JSON.stringify(beforeReload) === JSON.stringify(afterReload), screenshot: reloadShot };
  if (beforeReload.progressLabel !== "已发明 5 / 5" && beforeReload.done !== 5) add("P0", "完成5关后进度非5/5", null, null, JSON.stringify(beforeReload), reloadShot);
  if (!result.progress.kept || afterReload.progressLabel !== "已发明 5 / 5" || afterReload.done !== 5) add("P0", "刷新后进度丢失", null, null, JSON.stringify(result.progress), reloadShot);

  // console
  for (const e of cdp.events) {
    if (e.method === "Runtime.exceptionThrown") consoleErrors.push(JSON.stringify(e.params).slice(0, 240));
    if (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") consoleErrors.push(JSON.stringify(e.params.args || []).slice(0, 240));
    if (e.method === "Runtime.consoleAPICalled" && e.params.type === "warning") consoleWarnings.push(JSON.stringify(e.params.args || []).slice(0, 240));
    if (e.method === "Log.entryAdded") { const t = e.params.entry; if (t.level === "error") { if (/favicon/i.test(t.text || "") || /Manifest/i.test(t.text || "")) consoleP3.push(t.text); else consoleErrors.push((t.text || "").slice(0, 240)); } else if (t.level === "warning") { if (/favicon/i.test(t.text || "") || /Manifest/i.test(t.text || "")) consoleP3.push(t.text); else consoleWarnings.push((t.text || "").slice(0, 240)); } }
  }
  result.console = { errors: [...new Set(consoleErrors)], warnings: [...new Set(consoleWarnings)], p3: [...new Set(consoleP3)] };
  if (result.console.errors.length) add("P1", "console error", null, null, result.console.errors.slice(0, 3).join(" ; "), null);
  if (result.console.warnings.length) add("P2", "console warning", null, null, result.console.warnings.slice(0, 3).join(" ; "), null);

  const p0 = result.issues.filter(i => i.severity === "P0").length, p1 = result.issues.filter(i => i.severity === "P1").length, p2 = result.issues.filter(i => i.severity === "P2").length, p3 = result.issues.filter(i => i.severity === "P3").length;
  result.counts = { p0, p1, p2, p3 };
  result.result = p0 || p1 ? "FAIL" : "PASS";
  return result;
}

async function main() {
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(x => x.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl); await cdp.ready;
  await setupPage();
  const summary = [];
  let fail = 0;
  for (const no of STATIONS) {
    try {
      const r = await verifyStation(no);
      fs.writeFileSync(path.join(OUTROOT, `station-${no}.json`), JSON.stringify(r, null, 2));
      summary.push({ station: no, result: r.result, counts: r.counts, progress: r.progress.beforeReload, levels: r.levels.map(l => ({ id: l.id, rounds: l.rounds.length, modal: !!l.modal, result: l.result })) });
      console.log(`${no}: ${r.result} P0=${r.counts.p0} P1=${r.counts.p1} P2=${r.counts.p2} progress=${r.progress.beforeReload.progressLabel} -> ${r.progress.afterReload.progressLabel}`);
      if (r.counts.p0 || r.counts.p1) fail++;
    } catch (e) {
      console.log(`${no}: ERROR ${e.message}`);
      fs.writeFileSync(path.join(OUTROOT, `station-${no}.json`), JSON.stringify({ station: no, result: "BLOCKED", error: e.message, stack: e.stack }, null, 2));
      summary.push({ station: no, result: "BLOCKED", error: e.message });
      fail++;
    }
  }
  fs.writeFileSync(path.join(OUTROOT, "summary.json"), JSON.stringify({ version: VERSION, stations: summary, testedAt: new Date().toISOString(), overall: fail ? "FAIL" : "PASS" }, null, 2));
  cdp.ws.close(); chrome.kill("SIGKILL");
  process.exit(0);
}
main().catch(e => { console.error("FATAL", e.message, e.stack); try { chrome.kill("SIGKILL"); } catch {} process.exit(2); });
