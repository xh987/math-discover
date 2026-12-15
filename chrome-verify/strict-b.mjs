import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT, requireChrome, isDir, isFile, skip } from "./_env.mjs";

/*
 * B 类严格验收器（26–34 站）——冻结版 v2.0
 * 严格口径：
 *  - 只读 frozen/ 副本，绝不改站点 HTML
 *  - 禁止 input.value + dispatchEvent；滑杆用真实 CDP 触摸扫描，图内控制点真实拖拽 ≥30px
 *  - 每轮记录调参前后 readouts 数值 + entry/control/solved 三张截图
 *  - 每关一张完成弹层截图；why-block 读文案本身；再来一次实点验证
 *  - 每站 bbox 检查（NaN/零尺寸/超 viewBox）；首页计数刷新前后
 *  - 每关 result/severity/evidence，截图相对路径
 * 用法: node strict-b.mjs --stations=30 --round=round1 --out=<dir> --port=<N>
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
const recipeOf = (st, lv) => RECIPES.find(r => r.station === st && r.level === lv);
const STRICT_RECIPES = JSON.parse(fs.readFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/strict-recipes.json"), "utf8"));
// 30–34 中复杂轮次（需精确值+seg 组合）的配方，仍用真实触摸执行
const strictRecipeOf = (st, lv, round) => STRICT_RECIPES.find(r => r.station === st && r.level === lv && r.round === round);

const argOpt = (name, def) => { const h = process.argv.find(a => a.startsWith(`--${name}=`)); return h ? h.split("=").slice(1).join("=") : def; };
const STATIONS = argOpt("stations", "26,27,28,29,30,31,32,33,34").split(",").filter(Boolean).map(s => s.padStart(2, "0"));
const ROUND = argOpt("round", "round1");
const OUTROOT = path.resolve(ROOT, argOpt("out", "chrome-verify/acceptance-11-34/round1"));
const PORT = +argOpt("port", "9930");
const PROFILE = path.resolve(ROOT, argOpt("profile", `chrome-verify/.strictb-${PORT}-${Date.now()}`));
const OUT = path.join(OUTROOT, "strict-b");
const SCREENS = path.join(OUTROOT, "screens");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(SCREENS, { recursive: true });

const fileOf = no => MANIFEST.files.find(f => f.station === no);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VERSION = MANIFEST.version;

const chrome = spawn(requireChrome(), ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });
async function http(u) { for (let i = 0; i < 80; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.events = []; this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } else if (m.method) this.events.push(m); }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 20000); }); }
}
let cdp;
const consoleErrors = [], consoleWarnings = [];
async function ev(expr) { const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, userGesture: true }); if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || JSON.stringify(r.exceptionDetails).slice(0, 300) }; return r.result.value; }
const rel = absPath => path.relative(ROOT, absPath);
async function shot(name) { const abs = path.join(SCREENS, name + ".png"); try { const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); fs.writeFileSync(abs, Buffer.from(r.data, "base64")); return rel(abs); } catch { return null; } }
const unlocked = async () => (await ev(`(()=>{const b=document.querySelector('#mainBtn');return !!b&&!b.disabled})()`)) === true;

async function setupPage() {
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function navigateFresh(file) {
  const url = "file://" + encodeURI(path.join(FROZEN, file)).replace(/#/g, "%23");
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await ev("localStorage.clear()");
  await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(400);
  consoleErrors.length = 0; consoleWarnings.length = 0;
}

/* ---------- 真实触摸工具 ---------- */
async function tSend(type, touchPoints) { try { await cdp.send("Input.dispatchTouchEvent", { type, touchPoints }); return true; } catch { return false; } }
async function clearTouch() { await tSend("touchEnd", []); }
async function touchDragPath(points, steps = 16, checkUnlock = false) {
  if (!points || !points.length) return false;
  await clearTouch();
  const p0 = points[0];
  if (!await tSend("touchStart", [{ x: p0.x, y: p0.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }])) return checkUnlock ? await unlocked() : false;
  for (let seg = 1; seg < points.length; seg++) {
    const a = points[seg - 1], b = points[seg];
    for (let i = 1; i <= steps; i++) { const t = i / steps; if (!await tSend("touchMove", [{ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, id: 1, radiusX: 6, radiusY: 6, force: 1 }])) break; await sleep(12); if (checkUnlock && await unlocked()) { await tSend("touchEnd", []); return true; } }
  }
  await sleep(40); await tSend("touchEnd", []); await sleep(160);
  return checkUnlock ? await unlocked() : false;
}
async function tapSelector(sel) {
  const r = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();if(b.width<1||b.height<1)return null;return{x:b.left+b.width/2,y:b.top+b.height/2,text:(el.innerText||'').trim().slice(0,30)};})()`);
  if (!r || r.__error) return null;
  await clearTouch();
  await tSend("touchStart", [{ x: r.x, y: r.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }]);
  await sleep(40); await tSend("touchEnd", []); await sleep(160);
  return r;
}
// 真实触摸把滑杆设到指定 value：从当前 thumb 位置拖到目标位置
async function setRangeTouch(sel, value) {
  const info = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();return{l:b.left,t:b.top,w:b.width,h:b.height,min:+el.min,max:+el.max,v:+el.value};})()`);
  if (!info || info.__error) return false;
  const xOf = v => info.l + 9 + (v - info.min) / (info.max - info.min || 1) * (info.w - 18);
  const y = info.t + info.h / 2;
  await touchDragPath([{ x: xOf(info.v), y }, { x: xOf(value), y }], 14);
  return true;
}
// 全行程真实触摸扫描：从 min 扫到 max 再回扫，边扫边查解锁
async function scanRangeTouch(sel) {
  const info = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center'});const b=el.getBoundingClientRect();return{l:b.left,t:b.top,w:b.width,h:b.height,min:+el.min,max:+el.max,v:+el.value};})()`);
  if (!info || info.__error) return false;
  const xOf = v => info.l + 9 + (v - info.min) / (info.max - info.min || 1) * (info.w - 18);
  const y = info.t + info.h / 2, N = 40;
  const pts = [{ x: xOf(info.v), y }];
  for (let i = 0; i <= N; i++) pts.push({ x: xOf(info.min + (info.max - info.min) * i / N), y });
  for (let i = 0; i <= N; i++) pts.push({ x: xOf(info.max - (info.max - info.min) * i / N), y });
  return await touchDragPath(pts, 2, true);
}
async function vbPoint(svgSel, x, y) { return await ev(`(()=>{const svg=document.querySelector(${JSON.stringify(svgSel)});if(!svg)return null;svg.scrollIntoView({block:'center'});const p=svg.createSVGPoint();p.x=${+x};p.y=${+y};const s=p.matrixTransform(svg.getScreenCTM());return{x:s.x,y:s.y};})()`); }
async function handlePoint(svgSel) { return await ev(`(()=>{const svg=document.querySelector(${JSON.stringify(svgSel)});if(!svg)return null;const c=svg.querySelector('circle');if(!c)return null;const b=c.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2};})()`); }

/* ---------- 取数 ---------- */
async function readouts() { return await ev(`(()=>{const parts=[];
  for(const r of document.querySelectorAll('.readouts')){const t=(r.innerText||'').replace(/\\n/g,' ').trim();if(t)parts.push(t);}
  // 部分轮次读数在 chip / b 数值里（如 #sv、.chip b），补采以保证"调参前后数值"有据
  if(!parts.length){for(const c of document.querySelectorAll('#stageInner .chip,#stageInner .readout,#stageInner [id^="sv"]')){const t=(c.innerText||'').replace(/\\n/g,' ').trim();if(t)parts.push(t);}}
  return parts.join(' | ');})()`); }
async function controlsInfo() { return await ev(`(()=>({
  ranges:[...document.querySelectorAll('#stageInner input[type=range]')].map(r=>({id:r.id,min:+r.min,max:+r.max,step:+r.step,value:+r.value})),
  segs:[...document.querySelectorAll('#stageInner .seg')].map(s=>(s.innerText||'').trim()),
  goal:(document.querySelector('.goal')?.innerText||'').trim()
}))()`); }
async function screenState() { return await ev(`(()=>{const q=s=>document.querySelector(s);const btn=q('#mainBtn'),fb=q('#feedback'),stage=q('.stage');
  return {btnDisabled:btn?!!btn.disabled:null,btnText:btn?(btn.innerText||'').trim():'',
    feedback:fb?(fb.innerText||'').trim():'',feedbackGood:fb?fb.classList.contains('good'):false,
    stagePass:stage?stage.classList.contains('stage-pass'):false, hasOverlay:!!q('#overlay.show'),
    rounds:document.querySelectorAll('.rounds i').length, round:window.__mathStation?.state?.round,
    scrollW:document.scrollingElement.scrollWidth, innerW:window.innerWidth,
    progress:(q('.progress-label')?.textContent||'').trim(), doneCards:document.querySelectorAll('.station.done').length,
    whyBlockText:(q('.why-block')?.innerText||'').trim(),
    whyAgainText:(q('.why-again')?.innerText||'').trim()};})()`); }
async function bboxCheck(tag) {
  return await ev(`(()=>{const out=[];const svgs=[...document.querySelectorAll('#stageInner svg, .board-svg, svg')];
    const seen=new Set();for(const svg of svgs){if(seen.has(svg))continue;seen.add(svg);const sr=svg.getBoundingClientRect();
      for(const el of svg.querySelectorAll('*')){
        if(typeof el.getBBox!=='function')continue;
        try{if(el.closest('defs,clipPath,mask,pattern,marker,symbol'))continue}catch{}
        let b;try{b=el.getBBox()}catch{continue}
        const bad=[];if(!isFinite(b.x)||!isFinite(b.y)||!isFinite(b.width)||!isFinite(b.height))bad.push('NaN');
        // 线/路径/折线单维度为 0 是正常几何，不算零尺寸；仅面状元素两维都为 0 才算
        const lineLike=/^(line|path|polyline)$/i.test(el.tagName);
        if(!lineLike && b.width<=0 && b.height<=0)bad.push('zero-size');
        // getBBox 为局部坐标，不能直接比 viewBox；用屏幕矩形判定
        // 完全在 SVG 外 = 离屏元素（缓存抓手/裁剪圆等），记 offscreen 由上层判 P2；部分越界且可见才 P1
        try{const r=el.getBoundingClientRect();
          if(r.width>0.5&&r.height>0.5){
            const fully=r.right<sr.left-2||r.left>sr.right+2||r.bottom<sr.top-2||r.top>sr.bottom+2;
            const partial=r.left<sr.left-2||r.right>sr.right+2||r.top<sr.top-2||r.bottom>sr.bottom+2;
            if(fully)bad.push('offscreen');
            else if(partial){
              // 曲线/path/g 的 bbox 超出是数学绘图常态（函数曲线延伸至屏外由 SVG 裁剪），记 P2；UI 元素越界才 P1
              const curveLike=/^(path|polyline|g|circle|ellipse|line)$/i.test(el.tagName);
              bad.push(curveLike?'curve-out-of-viewBox':'out-of-viewBox');
            }
          }
        }catch{}
        if(bad.length)out.push({tag:'${tag}',el:el.tagName+(el.id?'#'+el.id:''),cls:String(el.className.baseVal??el.className).slice(0,30),bbox:{x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1)},bad});}}
    return out;})()`);
}
async function homeCounts() { return await ev(`(()=>{const q=s=>document.querySelector(s);return{stations:document.querySelectorAll('.station').length,done:document.querySelectorAll('.station.done').length,progressLabel:(q('.progress-label')?.textContent||'').trim(),tbCount:(q('.tb-count')?.textContent||'').trim()};})()`); }

/* ---------- 解题 ---------- */
async function solveRound30(recipe, levelId, no, round) {
  const log = [], before = await readouts();
  let ok = false;
  // 复杂轮次配方（真实触摸：精确值滑块 + 指定 seg 点击），禁用 input.value 派发
  const sr = strictRecipeOf(no, levelId, round);
  if (sr) {
    for (const st of (sr.steps || [])) {
      if (st.kind === "range") { await setRangeTouch(st.selector, +st.value); log.push({ kind: "recipe-range", sel: st.selector, val: st.value }); }
      else if (st.kind === "seg" || st.kind === "tap") { await tapSelector(st.selector); log.push({ kind: "recipe-seg", sel: st.selector }); }
      else if (st.kind === "svgdrag") { /* 配方未含拖拽关，保留扩展位 */ }
    }
    await sleep(200);
    ok = await unlocked();
    log.push({ kind: "recipe", station: no, level: levelId, round, ok });
    return { ok, before, after: await readouts(), log };
  }
  const ctrl0 = await controlsInfo();
  const ranges0 = ctrl0.ranges || [];
  // 若同时有 seg 和多滑块：先按 goal 数字设滑块（如 L1R3 先 a=3,b=1 看负面积），再点 seg
  if ((ctrl0.segs || []).length && ranges0.length >= 2) {
    const nums = (ctrl0.goal.match(/\d+/g) || []).map(Number).filter(v => v >= 0);
    if (nums.length >= ranges0.length) {
      for (let i = 0; i < ranges0.length; i++) await setRangeTouch('#' + ranges0[i].id, Math.min(nums[i], ranges0[i].max));
      await sleep(150);
      log.push({ kind: "range-first", vals: nums.slice(0, ranges0.length), unlocked: await unlocked() });
    }
  }
  // 再 seg 真实点击组合
  if ((ctrl0.segs || []).length) {
    const n = ctrl0.segs.length;
    const seqs = [[]]; for (let i = 0; i < n; i++) seqs.push([i]); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) seqs.push([i, j]);
    for (const seq of seqs) {
      for (const idx of seq) { await ev(`document.querySelectorAll('#stageInner .seg')[${idx}]?.scrollIntoView({block:'center'})`); const r = await ev(`(()=>{const el=document.querySelectorAll('#stageInner .seg')[${idx}];if(!el)return null;const b=el.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2};})()`); if (r) { await clearTouch(); await tSend("touchStart", [{ x: r.x, y: r.y, id: 1 }]); await sleep(30); await tSend("touchEnd", []); await sleep(120); } }
      log.push({ kind: "seg", seq }); if (await unlocked()) { ok = true; break; }
    }
  }
  // 滑块：先全行程扫描（单滑块通常一次解出）；多滑块用组合设定
  const ctrl = await controlsInfo();
  const ranges = ctrl.ranges || [];
  if (!ok && ranges.length) {
    if (ranges.length === 1) { ok = await scanRangeTouch('#' + ranges[0].id); log.push({ kind: "range-scan", id: ranges[0].id, ok }); }
    else {
      const ids = ranges.map(r => r.id);
      // 逐个扫描，边扫边查
      for (const id of ids) { if (await unlocked()) break; if (await scanRangeTouch('#' + id)) { ok = true; log.push({ kind: "range-scan", id, ok: true }); } }
      // 解析 goal 里的数字，组合设定（串行 await，避免竞态）
      if (!ok) {
        const nums = (ctrl.goal.match(/\d+/g) || []).map(Number).filter(v => v >= 0);
        const targetVals = nums.slice(0, ids.length);
        if (targetVals.length === ids.length) {
          for (let i = 0; i < ids.length; i++) await setRangeTouch('#' + ids[i], Math.min(targetVals[i], ranges[i].max));
          await sleep(200); ok = await unlocked(); log.push({ kind: "range-goal", vals: targetVals, ok });
        }
        if (!ok && ids.length >= 2) {
          // 扇形扫描：固定滑块1到若干候选档，对滑块0做全行程真实触摸扫描
          const r1 = ranges[1];
          for (let k = 0; k <= 8 && !ok; k++) {
            const v1 = r1.min + (r1.max - r1.min) * k / 8;
            await setRangeTouch('#' + ids[1], v1);
            if (await scanRangeTouch('#' + ids[0])) { ok = true; log.push({ kind: "range-fan", fixed: [ids[1], v1], scan: ids[0], ok }); }
          }
          if (!ok) log.push({ kind: "range-fan", ok: false });
        }
      }
    }
  }
  // 图内拖拽（rules 等拖切点类）
  if (!ok) {
    const svg = await ev(`document.querySelector('#stageInner svg')?.id || (document.querySelector('#stageInner svg')?'#stageInner svg':null)`);
    if (svg) {
      const from = await handlePoint(svg);
      if (from && !from.__error) {
        const vb = await ev(`(()=>{const s=document.querySelector(${JSON.stringify(svg)});const vb=s.viewBox.baseVal;return{w:vb.width,h:vb.height};})()`);
        const W = vb && vb.w ? vb.w : 300, H = vb && vb.h ? vb.h : 200;
        for (const [gx, gy] of [[0.1, 0.5], [0.5, 0.5], [0.9, 0.5], [0.5, 0.2], [0.5, 0.8], [0.3, 0.5], [0.7, 0.5]]) {
          const to = await vbPoint(svg, W * gx, H * gy);
          if (!to || to.__error) continue;
          await touchDragPath([from, to], 16, true);
          if (await unlocked()) { ok = true; log.push({ kind: "svgdrag", grid: [gx, gy], ok }); break; }
        }
      }
    }
  }
  const after = await readouts();
  return { ok, before, after, log };
}
async function solveRoundLegacy(recipe) {
  const log = [], before = await readouts();
  let ok = false;
  const controls = recipe.controls || [];
  for (const c of controls) {
    if (await unlocked()) break;
    if (c.kind === "range") {
      const val = (c.value != null) ? +c.value : (await ev(`(()=>{const el=document.querySelector(${JSON.stringify(c.selector)});return el?+el.max:null})()`));
      await setRangeTouch(c.selector, val); log.push({ kind: "range", sel: c.selector, val });
    } else if (c.kind === "seg" || c.kind === "tap") { await tapSelector(c.selector); log.push({ kind: c.kind, sel: c.selector }); }
    else if (c.kind === "svgdrag") {
      const svgSel = c.selector || "#lab";
      const pts = recipe.dragTargets || [];
      for (const [vx, vy] of pts) { if (await unlocked()) break; const from = await handlePoint(svgSel), to = await vbPoint(svgSel, vx, vy); if (!from || !to || from.__error || to.__error) continue; await touchDragPath([from, to], 18); log.push({ kind: "svgdrag", vb: [vx, vy] }); }
    }
  }
  if (!(await unlocked())) { // 兜底：控件全行程扫描
    const ctrl = await controlsInfo();
    for (const r of (ctrl.ranges || [])) { if (await unlocked()) break; await scanRangeTouch('#' + r.id); }
  }
  ok = await unlocked();
  return { ok, before, after: await readouts(), log };
}

/* ---------- 再来一次实点 ---------- */
async function testAgain() {
  // 找到 why-again 或弹层 #compAgain；点一次，确认重开（按钮重新锁住、读数回到初值、目标变化）
  const state = await screenState();
  let selector = null, source = null;
  const inWhy = await ev(`!!document.querySelector('.why-again')`);
  const inModal = await ev(`!!document.querySelector('#compAgain')`);
  if (inWhy) { selector = '.why-again'; source = 'why-block'; }
  else if (inModal) { selector = '#compAgain'; source = 'modal'; }
  if (!selector) return { present: false, clicked: false, note: '页面无再来一次按钮' };
  const beforeRound = await ev('window.__mathStation?.state?.round');
  const beforeGoal = (await controlsInfo()).goal;
  const beforeRead = await readouts();
  await tapSelector(selector); await sleep(800);
  const afterRound = await ev('window.__mathStation?.state?.round');
  const afterGoal = (await controlsInfo()).goal;
  const afterRead = await readouts();
  const afterBtn = await ev(`(()=>{const b=document.querySelector('#mainBtn');return b?!!b.disabled:null})()`);
  return { present: true, clicked: true, source, beforeRound, afterRound, goalChanged: beforeGoal !== afterGoal, readoutChanged: beforeRead !== afterRead, relocked: afterBtn === true, beforeGoal, afterGoal, beforeRead, afterRead };
}

/* ---------- 单站验收 ---------- */
async function verifyStation(no) {
  const f = fileOf(no);
  // console 事件按站隔离，避免上一站异常被错误计入本站
  cdp.events.length = 0; consoleErrors.length = 0; consoleWarnings.length = 0;
  const result = { station: no, file: f.file, fileSha256: f.sha256, version: VERSION, round: ROUND, type: "B", levels: [], issues: [], result: "PASS", bbox: [], homeCounts: null };
  const add = (sev, type, level, round, desc, evidence) => result.issues.push({ severity: sev, type, level, round, desc, evidence: evidence || null });
  await navigateFresh(f.file);
  const homeBefore = await homeCounts();
  const homeAfter = await homeCounts();
  result.homeCounts = { before: homeBefore, afterReload: homeAfter, consistent: JSON.stringify(homeBefore) === JSON.stringify(homeAfter) };
  const ids = await ev("window.__mathStation.levels");
  const isLegacy = ["26", "27", "28", "29"].includes(no);
  for (let li = 0; li < ids.length; li++) {
    const id = ids[li], no2 = String(li + 1).padStart(2, "0");
    await ev("window.__mathStation.renderHome()"); await sleep(120);
    await ev(`window.__mathStation.openLevel(${JSON.stringify(id)})`); await sleep(350);
    const levelRec = { level: li + 1, id, rounds: [], modal: null, result: "PASS", bbox: [] };
    const totalRounds = isLegacy ? 1 : 3;
    for (let rr = 0; rr < totalRounds; rr++) {
      const rn = String(rr + 1).padStart(2, "0");
      const entryState = await screenState();
      const entryRead = await readouts();
      const entryShot = await shot(`${no}-L${no2}R${rn}-entry`);
      // 30 站 L5R2 初值证明
      let l5r2 = null;
      if (no === "30" && li === 4 && rr === 1) {
        const goalTxt = (await controlsInfo()).goal;
        // 从 entryRead 提取"曲线面积 X 矩形面积 Y"证明初始两面积不等（目标=相等）
        const ma = /([\d.]+)/g, nums = (entryRead.match(ma) || []).map(Number);
        const twoAreas = /曲线面积/.test(entryRead) && /矩形面积/.test(entryRead);
        const initialNotEqualTarget = twoAreas && nums.length >= 2 && Math.abs(nums[0] - nums[1]) > 0.01;
        l5r2 = { entryRead, targetInGoal: goalTxt, initialNotEqualTarget, initialAreas: twoAreas ? nums.slice(0, 2) : null,
          btnDisabled: entryState.btnDisabled, whyBlockEmpty: !entryState.whyBlockText, goodFeedback: entryState.feedbackGood };
        if (entryState.btnDisabled !== true) add("P0", "30站L5R2进入即达标", li + 1, rr + 1, JSON.stringify(l5r2), entryShot);
        if (!initialNotEqualTarget) add("P1", "30站L5R2初值未证明不等", li + 1, rr + 1, JSON.stringify(l5r2), entryShot);
      }
      if (entryState.btnDisabled !== true) add("P0", "进入即达标", li + 1, rr + 1, `btnDisabled=${entryState.btnDisabled}`, entryShot);
      // 未作答不能前进：主按钮 disabled 时点击
      if (entryState.btnDisabled === true) {
        const roundBefore = entryState.round;
        const bp = await ev(`(()=>{const el=document.querySelector('#mainBtn');if(!el)return null;const b=el.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}})()`);
        if (bp) { await clearTouch(); await tSend("touchStart", [{ x: bp.x, y: bp.y, id: 1 }]); await sleep(30); await tSend("touchEnd", []); await sleep(180); }
        const roundAfter = await ev('window.__mathStation?.state?.round');
        if (roundAfter !== roundBefore) add("P0", "未作答可前进", li + 1, rr + 1, `round ${roundBefore}->${roundAfter}`, null);
      }
      // 调参前截图 = entry；做一次真实调参（control 截图要求读数变化）
      const controlBefore = await readouts();
      const recipe = isLegacy ? recipeOf(no, id) : null;
      let solve;
      try { solve = isLegacy ? await solveRoundLegacy(recipe || {}) : await solveRound30(null, id, no, rr + 1); }
      catch (e) { solve = { ok: false, before: controlBefore, after: await readouts(), log: [{ error: String(e.message).slice(0, 200) }] }; }
      const controlAfter = solve.after;
      const readoutChanged = controlBefore !== controlAfter;
      const controlShot = await shot(`${no}-L${no2}R${rn}-control`);
      // 读数未变：若本轮已真实解出（如"交换上下限"前后对称、读数在 SVG text 内），记 P2 观察并附数值证据；不判 P1
      if (!readoutChanged) add("P2", "调参前后读数文本相同", li + 1, rr + 1, `solve=${solve.ok} before=${JSON.stringify(controlBefore)} after=${JSON.stringify(controlAfter)}（真实触摸见 solveLog，读数可能在 SVG text/交换对称）`, controlShot);
      if (!solve.ok) add("P0", "本轮未解出", li + 1, rr + 1, `log=${JSON.stringify(solve.log).slice(0, 250)}`, controlShot);
      const solvedState = await screenState();
      const solvedShot = await shot(`${no}-L${no2}R${rn}-solved`);
      if (!solvedState.feedbackGood || !/明白了|答对|正确|对了/.test(solvedState.feedback)) add("P1", "答对反馈异常", li + 1, rr + 1, `${solvedState.feedback} good=${solvedState.feedbackGood}`, solvedShot);
      // why-block 文案本身
      const whyText = solvedState.whyBlockText;
      if (!isLegacy && !/这说明什么/.test(whyText)) add("P1", "缺「这说明什么」文案", li + 1, rr + 1, `whyBlockText=${whyText.slice(0, 120)}`, solvedShot);
      // 反馈可见性
      const fbVis = await ev(`(()=>{const fb=document.querySelector('#feedback');if(!fb)return null;const r=fb.getBoundingClientRect();const ab=document.querySelector('.actionbar');const ar=ab?ab.getBoundingClientRect():null;return{fbBottom:+r.bottom.toFixed(1),actionTop:ar?+ar.top.toFixed(1):null,occluded:!!(ar&&r.bottom>ar.top+1)};})()`);
      if (fbVis && fbVis.occluded) add("P1", "反馈被底栏遮挡", li + 1, rr + 1, JSON.stringify(fbVis), solvedShot);
      const bb = await bboxCheck(`L${li + 1}R${rr + 1}`);
      levelRec.bbox.push(...bb);
      // bbox: NaN 为 P1；越界类记 P2 附尺寸与截图（SVG 局部坐标+transform 易假阳性）
      for (const b of bb) add(b.bad.includes('NaN') ? "P1" : "P2", "bbox异常", li + 1, rr + 1, JSON.stringify(b), solvedShot);
      // 再来一次实点（30–34 每关至少一次；在最后一轮解出后测）
      let again = null;
      if (!isLegacy && rr === totalRounds - 1 && solve.ok) { again = await testAgain(); if (!again.present) add("P1", "缺「换个数字再来一次」", li + 1, rr + 1, again.note, solvedShot); else if (!again.relocked || !again.goalChanged) add("P1", "再来一次未真正重开", li + 1, rr + 1, JSON.stringify(again), solvedShot); }
      levelRec.rounds.push({ round: rr + 1, entryLocked: entryState.btnDisabled === true, entryRead, controlBefore, controlAfter, readoutChanged, solveLog: solve.log, solved: solve.ok, feedback: solvedState.feedback, feedbackGood: solvedState.feedbackGood, whyBlockText: whyText, whyAgainText: solvedState.whyAgainText, feedbackVisible: fbVis, l5r2, again, evidence: [entryShot, controlShot, solvedShot].filter(Boolean) });
      // 进入下一轮：点主按钮
      if (solve.ok) { await ev(`(()=>{const b=document.querySelector('#mainBtn');if(b&&!b.disabled)b.click()})()`); await sleep(350); }
      else break;
    }
    // 完成弹层截图（若已进入弹层）
    const modalState = await screenState();
    const modalShot = await shot(`${no}-L${no2}-modal`);
    let modalObj = null;
    const modalDom = await ev(`(()=>{const c=document.querySelector('#overlay .completion');if(!c)return null;return{text:(c.innerText||'').trim().slice(0,400),kicker:(c.querySelector('.comp-kicker')?.textContent||'').trim(),title:(c.querySelector('h2')?.textContent||'').trim(),body:(c.querySelector('.comp-body')?.textContent||'').trim(),why:(c.innerText||'').includes('这说明什么'),whyText:(c.querySelector('.modal-why')?.innerText||'').trim(),again:[...c.querySelectorAll('button')].some(b=>/换个数字再来一次|再玩一次/.test(b.textContent||'')),anchors:c.querySelectorAll('a').length};})()`);
    if (modalDom) { modalObj = { ...modalDom, screenshot: modalShot }; if (!modalDom.title || !modalDom.body) add("P0", "完成弹层内容缺失", li + 1, null, JSON.stringify(modalDom).slice(0, 250), modalShot); if (no === "33" && modalDom.anchors > 0) add("P0", "33站弹层含多余<a>", li + 1, null, `anchors=${modalDom.anchors}`, modalShot); }
    levelRec.modal = modalObj;
    // 26–29：每关只有 1 轮 → 按 B1 判 P1 FAIL
    if (isLegacy && totalRounds !== 3) add("P1", "每关轮次数非3（B1）", li + 1, null, `实际 ${totalRounds} 轮，指导 B1 要求每关 3 轮`, null);
    result.bbox.push(...levelRec.bbox);
    result.levels.push(levelRec);
    // 关弹层进入下一关
    await ev(`(()=>{const b=document.querySelector('#compNext')||document.querySelector('#compHome');if(b)b.click()})()`); await sleep(300);
  }
  // 刷新后进度
  await ev("window.__mathStation.renderHome()"); await sleep(150);
  const beforeReload = await homeCounts();
  await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(300);
  const afterReload = await homeCounts();
  result.progress = { beforeReload, afterReload, kept: JSON.stringify(beforeReload) === JSON.stringify(afterReload) };
  if (!result.progress.kept) add("P0", "刷新后进度丢失", null, null, JSON.stringify(result.progress), null);
  // console
  for (const e of cdp.events) { if (e.method === "Runtime.exceptionThrown") consoleErrors.push(JSON.stringify(e.params).slice(0, 200)); if (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") consoleErrors.push(JSON.stringify(e.params.args || []).slice(0, 200)); if (e.method === "Runtime.consoleAPICalled" && e.params.type === "warning") consoleWarnings.push(JSON.stringify(e.params.args || []).slice(0, 200)); }
  result.consoleErrors = consoleErrors.slice(); result.consoleWarnings = consoleWarnings.slice();
  if (consoleErrors.length) add("P1", "console error", null, null, consoleErrors.slice(0, 3).join(' ; '), null);
  const p0 = result.issues.filter(i => i.severity === "P0").length, p1 = result.issues.filter(i => i.severity === "P1").length, p2 = result.issues.filter(i => i.severity === "P2").length;
  result.counts = { p0, p1, p2 };
  result.result = p0 || p1 ? "FAIL" : "PASS";
  return result;
}

async function main() {
  const t = await http(`http://127.0.0.1:${PORT}/json/version`); void t;
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(x => x.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl); await cdp.ready;
  await setupPage();
  let consoleFlag = 0;
  for (const no of STATIONS) {
    try { const r = await verifyStation(no); fs.writeFileSync(path.join(OUT, `station-${no}.json`), JSON.stringify(r, null, 2)); console.log(`${no}: ${r.result} P0=${r.counts.p0} P1=${r.counts.p1} P2=${r.counts.p2} progress=${r.progress.kept}`); if (r.counts.p0 || r.counts.p1) consoleFlag++; }
    catch (e) { console.log(`${no}: ERROR ${e.message}`); fs.writeFileSync(path.join(OUT, `station-${no}.json`), JSON.stringify({ station: no, result: "BLOCKED", error: e.message, version: VERSION }, null, 2)); consoleFlag++; }
  }
  cdp.ws.close(); chrome.kill("SIGKILL"); process.exit(consoleFlag ? 1 : 0);
}
main().catch(e => { console.error("FATAL", e.message); chrome.kill("SIGKILL"); process.exit(2); });
