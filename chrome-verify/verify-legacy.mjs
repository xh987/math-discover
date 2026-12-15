import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/*
 * 26–29 旧结构验收器（每关 1 轮）。用法:
 *   node verify-legacy.mjs --stations=26,27,28,29 --out=<dir> --port=<N> --round=<r1|r2>
 * 依据 legacy-recipes-draft.json 的配方，用真实 CDP 触摸解题并逐关取证。
 * 只读站点文件，操作在浏览器内完成。
 */
const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const argOpt = (name, def) => { const h = process.argv.find(a => a.startsWith(`--${name}=`)); return h ? h.split("=").slice(1).join("=") : def; };
const STATIONS = argOpt("stations", "26,27,28,29").split(",").filter(Boolean);
const OUT = path.resolve(ROOT, argOpt("out", "chrome-verify/acceptance-11-34/round1/legacy"));
const ROUND = argOpt("round", "r1");
const PORT = +argOpt("port", "9600");
const PROFILE = path.resolve(ROOT, argOpt("profile", `chrome-verify/.legacy-${PORT}-${Date.now()}`));
const RECIPES = JSON.parse(fs.readFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/legacy-recipes-draft.json"), "utf8"));
const recipeOf = (st, lv) => RECIPES.find(r => r.station === st && r.level === lv);
fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });

async function http(u) { for (let i = 0; i < 80; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 10000); }); }
}
let cdp;
const consoleEvents = [];
const ev = async expression => { const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }); if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || JSON.stringify(r.exceptionDetails).slice(0, 300) }; return r.result.value; };
const unlocked = async () => { const v = await ev(`(() => { const b=document.querySelector('#mainBtn'); return !!b && !b.disabled; })()`); return v === true; };
const shot = async name => { try { const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); fs.writeFileSync(path.join(OUT, name + ".png"), Buffer.from(r.data, "base64")); return true; } catch { return false; } };

async function clickSel(sel) {
  const r = await ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; el.scrollIntoView({block:'center'}); const b=el.getBoundingClientRect(); if(b.width<1||b.height<1) return null; return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
  if (!r || r.__error) return false;
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(120);
  return true;
}
async function setRangeByTouch(sel, value) {
  const info = await ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; el.scrollIntoView({block:'center'}); const b=el.getBoundingClientRect(); const min=+el.min||0,max=+el.max||100,v=+el.value; const pad=9; const sx=b.left+pad+(max===min?0:(v-min)/(max-min))*(b.width-pad*2); const tx=b.left+pad+(max===min?0:(${+value}-min)/(max-min))*(b.width-pad*2); return {sx,sy:b.top+b.height/2,tx,ty:b.top+b.height/2}; })()`);
  if (!info || info.__error) return false;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: info.sx, y: info.sy, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  for (let i = 1; i <= 14; i++) { const t = i / 14; await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: info.sx + (info.tx - info.sx) * t, y: info.sy + (info.ty - info.sy) * t, id: 1, radiusX: 8, radiusY: 8, force: 1 }] }); await sleep(14); }
  await sleep(40); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(180);
  return true;
}
// svgVbToScreen: 把 SVG viewBox 坐标转屏幕坐标
async function vbPoint(svgSel, x, y) {
  return await ev(`(() => { const svg=document.querySelector(${JSON.stringify(svgSel)}); if(!svg) return null; svg.scrollIntoView({block:'center'}); const p=svg.createSVGPoint(); p.x=${+x}; p.y=${+y}; const s=p.matrixTransform(svg.getScreenCTM()); return {x:s.x,y:s.y}; })()`);
}
// 抓手圆点屏幕坐标
async function handlePoint(svgSel) {
  return await ev(`(() => { const svg=document.querySelector(${JSON.stringify(svgSel)}); if(!svg) return null; const c=svg.querySelector('circle'); if(!c) return null; const b=c.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
}
async function touchDrag(from, to, steps = 16) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  for (let i = 1; i <= steps; i++) { const t = i / steps; const e = t * t * (3 - 2 * t); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, id: 1, radiusX: 8, radiusY: 8, force: 1 }] }); await sleep(14); }
  await sleep(40); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(200);
}
// 解析 svgDragPlan 里的目标 viewBox 坐标（从 "(X, Y)" 文本中提取最后一组坐标）
function parsePlanPoints(plan) {
  const pts = [];
  const re = /\(([-\d.]+),\s*([-\d.]+)\)/g;
  let m;
  while ((m = re.exec(plan))) pts.push([parseFloat(m[1]), parseFloat(m[2])]);
  return pts;
}

async function solveLevel(recipe) {
  const log = [];
  const controls = recipe.controls || [];
  for (const c of controls) {
    if (await unlocked()) break;
    if (c.kind === "range") {
      // 优先用配方显式 value；否则从 detail 提取目标 value
      const mv = /value\s*设为\s*([-\d.]+)/.exec(c.detail || "") || /value\s*=\s*([-\d.]+)/.exec(c.detail || "");
      let val = (c.value != null) ? +c.value : (mv ? parseFloat(mv[1]) : null);
      if (val == null) {
        // 取 max
        val = await ev(`(() => { const el=document.querySelector(${JSON.stringify(c.selector)}); return el?+el.max:null; })()`);
      }
      await setRangeByTouch(c.selector, val);
      log.push({ kind: "range", sel: c.selector, value: val, unlocked: await unlocked() });
    } else if (c.kind === "seg") {
      await clickSel(c.selector);
      log.push({ kind: "seg", sel: c.selector, unlocked: await unlocked() });
    } else if (c.kind === "tap") {
      await clickSel(c.selector);
      log.push({ kind: "tap", sel: c.selector, unlocked: await unlocked() });
    } else if (c.kind === "svgdrag") {
      const svgSel = c.selector || "#lab";
      const pts = recipe.dragTargets || parsePlanPoints(recipe.svgDragPlan || "");
      if (!pts.length) { log.push({ kind: "svgdrag", error: "no target points parsed" }); continue; }
      for (const [vx, vy] of pts) {
        if (await unlocked()) break;
        const from = await handlePoint(svgSel);
        const to = await vbPoint(svgSel, vx, vy);
        if (!from || !to || from.__error || to.__error) { log.push({ kind: "svgdrag", error: "point missing", from, to }); continue; }
        // 连续扫掠型（collect）需要从起点到终点一次手势；其余每目标独立拖。
        await touchDrag(from, to);
        log.push({ kind: "svgdrag", vb: [vx, vy], unlocked: await unlocked() });
      }
    }
  }
  return log;
}

async function screenInfo() {
  return await ev(`(() => {
    const q=s=>document.querySelector(s);
    const btn=q('#mainBtn'), fb=q('#feedback'), c=q('#overlay .completion')||q('.completion');
    const why=q('#stageInner .why-block');
    return {
      btnDisabled: btn?!!btn.disabled:null,
      btnText: btn?(btn.innerText||'').trim():'',
      feedback: fb?(fb.innerText||'').trim():'',
      feedbackGood: fb?fb.classList.contains('good'):false,
      rounds: document.querySelectorAll('.rounds i').length,
      overlay: !!q('#overlay.show')||!!c,
      modal: c?{
        text:(c.innerText||'').trim().slice(0,500),
        kicker:(c.querySelector('.comp-kicker')?.textContent||'').trim(),
        badge:(c.querySelector('.comp-badge')?.textContent||'').trim(),
        title:(c.querySelector('h2')?.textContent||'').trim(),
        body:(c.querySelector('.comp-body')?.textContent||'').trim(),
        takeaway:(c.querySelector('.takeaway')?.innerText||'').trim(),
        hasNext:!!c.querySelector('#compNext'),
        why:(c.innerText||'').includes('这说明什么'),
        again:[...c.querySelectorAll('button')].some(b=>/换个数字再来一次|再玩一次/.test(b.textContent||''))
      }:null,
      whyBlock:!!why,
      scrollW:document.scrollingElement.scrollWidth, innerW:window.innerWidth,
      progress:(q('.progress-label')?.textContent||'').trim(),
      doneCards:document.querySelectorAll('.station.done').length
    };
  })()`);
}

async function verifyStation(n) {
  const file = fs.readdirSync(ROOT).find(f => new RegExp(`^数学发明家-第${n}站-`).test(f) && !/分层操作版/.test(f));
  const url = "file://" + encodeURI(path.join(ROOT, file));
  const result = { station: n, file, round: ROUND, levels: [], issues: [], result: "PASS" };
  const add = (type, sev, level, desc, evidence) => result.issues.push({ type, sev, level, desc, evidence });
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await ev("localStorage.clear()");
  await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(400);
  consoleEvents.length = 0;
  const ids = await ev("window.__mathStation.levels");
  for (let li = 0; li < ids.length; li++) {
    const id = ids[li];
    // 每次都从首页重新进入，保证干净
    await ev("window.__mathStation.renderHome()");
    await sleep(150);
    await ev(`window.__mathStation.openLevel(${JSON.stringify(id)})`);
    await sleep(400);
    const entry = await screenInfo();
    await shot(`${n}-L${String(li + 1).padStart(2, "0")}-entry`);
    if (entry.btnDisabled !== true) add("进入即达标", "P0", li + 1, `btnDisabled=${entry.btnDisabled}`, `${n}-L${String(li+1).padStart(2,"0")}-entry.png`);
    if (entry.rounds !== 3) add("轮次数非3（旧结构差异）", "P2", li + 1, `实际 ${entry.rounds} 个圆点，指导要求 3`, null);
    if (entry.scrollW > entry.innerW + 1) add("横向溢出", "P1", li + 1, `scrollW=${entry.scrollW} innerW=${entry.innerW}`, null);
    const recipe = recipeOf(n, id);
    let solveLog = [];
    if (recipe) {
      try { solveLog = await solveLevel(recipe); }
      catch (e) { add("解题异常", "P1", li + 1, e.message.slice(0, 200), null); }
    } else {
      add("缺解题配方", "P1", li + 1, `未找到 ${n}/${id} 的配方`, null);
    }
    await sleep(300);
    const solved = await screenInfo();
    await shot(`${n}-L${String(li + 1).padStart(2, "0")}-solved`);
    if (solved.btnDisabled !== false) add("无法解出本关", "P0", li + 1, `btnDisabled=${solved.btnDisabled} feedback=${solved.feedback}`, `${n}-L${String(li+1).padStart(2,"0")}-solved.png`);
    if (!solved.feedbackGood || !/明白了|答对|正确|对了/.test(solved.feedback)) add("答对反馈异常", "P1", li + 1, `${solved.feedback} / good=${solved.feedbackGood}`, null);
    // 6.x 反馈可见性：简单用 feedbackGood + 无溢出近似，详细见 B 类脚本
    const fbVis = await ev(`(() => { const fb=document.querySelector('#feedback'); if(!fb) return null; const r=fb.getBoundingClientRect(); const ab=document.querySelector('.actionbar'); const ar=ab?ab.getBoundingClientRect():null; return {fbBottom:r.bottom, actionTop:ar?ar.top:null, occluded: !!(ar && r.bottom>ar.top+1)}; })()`);
    if (fbVis && fbVis.occluded) add("反馈被底栏遮挡", "P1", li + 1, JSON.stringify(fbVis), null);
    result.levels.push({ level: li + 1, id, goal: recipe ? recipe.goal : "", entry, solveLog, solved, feedbackVisible: fbVis });
    // 点主按钮进弹层
    if (solved.btnDisabled === false) {
      await clickSel("#mainBtn");
      await sleep(500);
      const modalState = await screenInfo();
      await shot(`${n}-L${String(li + 1).padStart(2, "0")}-modal`);
      if (!modalState.modal) add("完成弹层缺失", "P0", li + 1, "", null);
      else if (!modalState.modal.title || !modalState.modal.body || !modalState.modal.takeaway || !modalState.modal.hasNext) add("完成弹层内容缺失", "P0", li + 1, JSON.stringify(modalState.modal).slice(0, 250), null);
      // 26–29 旧结构：why/again 缺失记 P2
      if (modalState.modal && !modalState.modal.why) add("弹层缺「这说明什么」（P2 旧结构）", "P2", li + 1, "", null);
      if (modalState.modal && !modalState.modal.again) add("弹层缺「换个数字再来一次」（P2 旧结构）", "P2", li + 1, "", null);
      result.levels[result.levels.length - 1].modal = modalState.modal;
      // 下一关 or 回首页
      await clickSel("#compNext");
      await sleep(400);
    } else {
      // 无法解出，尝试回首页继续
      await ev("window.__mathStation.renderHome()");
      await sleep(200);
    }
  }
  // 全部完成后刷新验证
  await ev("window.__mathStation.renderHome()");
  await sleep(300);
  const homeDone = await screenInfo();
  await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(400);
  const homeReload = await screenInfo();
  await shot(`${n}-home-reload`);
  const solvedCount = result.levels.filter(l => l.solved && l.solved.btnDisabled === false).length;
  result.refresh = { doneBefore: homeDone.doneCards, progressBefore: homeDone.progress, doneAfter: homeReload.doneCards, progressAfter: homeReload.progress, solvedCount,
    ok: homeReload.doneCards === homeDone.doneCards && homeDone.doneCards === solvedCount && homeReload.progress === homeDone.progress };
  if (!result.refresh.ok) add("刷新后进度丢失/不一致", "P0", 0, JSON.stringify(result.refresh), null);
  const errs = consoleEvents.filter(e => e.kind === "exception" || e.kind === "console.error");
  result.consoleErrors = errs;
  if (errs.length) add("console 报错", "P1", 0, errs.map(e => e.text).join(" | ").slice(0, 300), null);
  const blocking = result.issues.filter(i => i.sev !== "P2");
  result.p0 = result.issues.filter(i => i.sev === "P0").length;
  result.p1 = blocking.filter(i => i.sev === "P1").length;
  result.p2 = result.issues.filter(i => i.sev === "P2").length;
  result.result = blocking.length === 0 ? (result.p2 ? "PASS（带问题）" : "PASS") : "FAIL";
  return result;
}

let cdpReady = false;
try {
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  cdp.ws.addEventListener("message", e => { const m = JSON.parse(e.data); if (m.method === "Runtime.exceptionThrown") consoleEvents.push({ kind: "exception", text: (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description) || m.params.exceptionDetails.text || "" }); if (m.method === "Runtime.consoleAPICalled" && ["error"].includes(m.params.type)) consoleEvents.push({ kind: "console.error", text: m.params.args.map(a => a.value ?? a.description ?? "").join(" ").slice(0, 300) }); });
  cdpReady = true;

  const results = [];
  for (const n of STATIONS) {
    console.error(`\n===== 第${n}站 =====`);
    const r = await verifyStation(n);
    fs.writeFileSync(path.join(OUT, `station-${n}.json`), JSON.stringify(r, null, 2));
    results.push(r);
    console.error(`${n}: ${r.result} P0=${r.p0} P1=${r.p1} P2=${r.p2} 刷新=${r.refresh.ok}`);
    for (const i of r.issues) console.error(`  - [${i.sev}] ${i.type} @L${i.level}: ${i.desc}`);
  }
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(results, null, 2));
  console.log("done " + results.length);
} catch (e) { console.error("ERR", e.message); process.exitCode = 1; }
finally { await sleep(200); chrome.kill("SIGKILL"); setTimeout(() => process.exit(process.exitCode || 0), 300); }
