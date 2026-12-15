import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME = process.env.CHROME_PATH || "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/retry-check");
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const files = {
  "17": fs.readdirSync(ROOT).find(f => /^(?:数学发明家-)?第17站-.*分层操作版\.html$/.test(f)),
  "18": fs.readdirSync(ROOT).find(f => /^(?:数学发明家-)?第18站-.*分层操作版\.html$/.test(f)),
  "19": fs.readdirSync(ROOT).find(f => /^(?:数学发明家-)?第19站-.*分层操作版\.html$/.test(f))
};

const port = 9750;
const profile = path.join(ROOT, "chrome-verify/retry-profile");
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage",
  "--allow-file-access-from-files", "--hide-scrollbars", "--window-size=375,667",
  "--force-device-scale-factor=2", "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", () => {});

async function httpJson(url) {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(url); return await r.json(); } catch { await sleep(200); }
  }
  throw new Error("chrome not reachable");
}
class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
      this.ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id); this.pending.delete(m.id);
          m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
        } else if (m.method && this.handlers.has(m.method)) this.handlers.get(m.method).forEach(h => h(m.params));
      };
    });
  }
  on(m, fn) { if (!this.handlers.has(m)) this.handlers.set(m, []); this.handlers.get(m).push(fn); }
  async send(method, params = {}, timeout = 20000) {
    await this.ready; const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("timeout " + method)); } }, timeout);
    });
  }
}

let cdp, consoleEvents = [];
async function evaluate(expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || "eval error" };
  return r.result.value;
}
async function waitLoad() {
  for (let i = 0; i < 100; i++) { try { if (await evaluate("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(400);
}
async function clickAt(x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await sleep(100);
}
async function clickSel(sel) {
  const r = await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
  if (!r || r.__error) throw new Error("missing " + sel);
  await clickAt(r.x, r.y);
}
async function touchDrag(from, to) {
  const steps = 14;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  await sleep(35);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t * t * (3 - 2 * t);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
    await sleep(16);
  }
  await sleep(40);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(320);
}
async function pointOf(spec) {
  if (typeof spec === "string") return await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(spec)}); if(!e) return null; e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
  return await evaluate(`(() => { const svg=document.querySelector('.board-svg'); svg.scrollIntoView({block:'center'}); const p=svg.createSVGPoint(); p.x=${spec[0]}; p.y=${spec[1]}; const s=p.matrixTransform(svg.getScreenCTM()); return {x:s.x,y:s.y}; })()`);
}
async function runActions(actions) {
  for (const a of actions) {
    if (a.type === "wait") { await sleep(a.ms); continue; }
    if (a.type === "range") {
      const r = await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(a.sel)}); e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); const p=(e.value-e.min)/(e.max-e.min); return {x:b.left+p*b.width,y:b.top+b.height/2, b:{left:b.left,top:b.top,width:b.width,height:b.height}, min:+e.min,max:+e.max}; })()`);
      const tx = r.b.left + (a.value - r.min) / (r.max - r.min) * r.b.width;
      await touchDrag({ x: r.x, y: r.y }, { x: tx, y: r.y });
      continue;
    }
    if (a.type === "dragBy") {
      const r = await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(a.fromSel)}); e.scrollIntoView({block:'center'}); const svg=document.querySelector('.board-svg'); const b=e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2,s:svg.getBoundingClientRect().width/320}; })()`);
      await touchDrag({ x: r.x, y: r.y }, { x: r.x + a.dx * r.s, y: r.y + a.dy * r.s });
      continue;
    }
    const from = await pointOf(a.fromSel);
    const to = await pointOf(a.toSel || a.to);
    await touchDrag(from, to);
  }
}

const cases = [
  { st: "17", id: "est", actions: [
    { type: "drag", fromSel: "#leftClamp", toSel: "#estTgtL" },
    { type: "drag", fromSel: "#rightClamp", toSel: "#estTgtR" }
  ], variantHint: "#estIneq", expectVariant: "√2" },
  { st: "18", id: "poly", actions: [
    { type: "drag", fromSel: "#polyX2", toSel: "#polyTgtX2" },
    { type: "drag", fromSel: "#polyAX", toSel: "#polyTgtAX" },
    { type: "drag", fromSel: "#polyBX", toSel: "#polyTgtBX" }
  ], variantHint: ".panel-title", expectVariant: "x+1" },
  { st: "18", id: "factor", actions: [
    { type: "dragBy", fromSel: "#facRight", dx: 30, dy: 0 },
    { type: "dragBy", fromSel: "#facBottom", dx: 0, dy: 30 }
  ], variantHint: ".panel-title", expectVariant: "+4" },
  { st: "19", id: "ration", actions: [
    { type: "drag", fromSel: "#ratChip", toSel: "#ratFrac" },
    { type: "drag", fromSel: "#ratProd", toSel: "#ratBox" }
  ], variantHint: "#ratVal", expectVariant: "√3" }
];

const report = [];
try {
  const tabs = await httpJson(`http://127.0.0.1:${port}/json`);
  const page = tabs.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
  cdp.on("Runtime.consoleAPICalled", p => { if (["error", "warning"].includes(p.type)) consoleEvents.push(p.type + ": " + p.args.map(a => a.value ?? a.description ?? "").join(" ")); });
  cdp.on("Runtime.exceptionThrown", p => consoleEvents.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text)));
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });

  for (const c of cases) {
    consoleEvents = [];
    const url = "file://" + encodeURI(path.join(ROOT, files[c.st])).replace(/#/g, "%23");
    await cdp.send("Page.navigate", { url });
    await waitLoad();
    await evaluate("localStorage.clear()");
    await cdp.send("Page.reload", { ignoreCache: true });
    await waitLoad();
    await evaluate(`document.querySelector('.station[data-id="${c.id}"]').click()`);
    await sleep(350);
    const entryOverflow = await evaluate(`document.documentElement.scrollWidth > 375 || document.querySelector('.level-scroll').scrollWidth > 375`);
    await runActions(c.actions);
    const first = await evaluate(`({ fb: document.querySelector('#feedback').innerText, disabled: document.querySelector('#mainBtn').disabled })`);
    console.log("  first:", first.fb.slice(0, 80), "disabled=" + first.disabled);
    await clickSel("#mainBtn");
    await sleep(500);
    const modal1 = await evaluate(`(() => { const o=document.querySelector('.completion'); return o ? {text:o.innerText, hasRetry:o.innerText.includes('换个数字再来一次'), hasTake:o.innerText.includes('这说明什么')} : null; })()`);
    await clickSel("#compRetry");
    await sleep(500);
    const retryState = await evaluate(`({ title: document.querySelector('.tb-title b')?.innerText, disabled: document.querySelector('#mainBtn')?.disabled, hint: (document.querySelector(${JSON.stringify(c.variantHint)})||{}).innerText || '', count: document.querySelector('.tb-count')?.innerText })`);
    const retryLayout = await evaluate(`(() => {
      const sc = document.querySelector('.level-scroll');
      const fb = document.querySelector('#feedback').getBoundingClientRect();
      const ab = document.querySelector('.actionbar').getBoundingClientRect();
      return { hOverflow: sc.scrollWidth > 375 || document.documentElement.scrollWidth > 375, occluded: fb.bottom > ab.top + 1, scrollH: sc.scrollHeight, clientH: sc.clientHeight };
    })()`);
    const shotLevel = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, c.st + "-" + c.id + "-retry-level.png"), Buffer.from(shotLevel.data, "base64"));
    await runActions(c.actions);
    const second = await evaluate(`({ fb: document.querySelector('#feedback').innerText, disabled: document.querySelector('#mainBtn').disabled })`);
    await clickSel("#mainBtn");
    await sleep(500);
    const modal2 = await evaluate(`(() => { const o=document.querySelector('.completion'); return o ? {text:o.innerText, hasRetry:o.innerText.includes('换个数字再来一次'), hasTake:o.innerText.includes('这说明什么')} : null; })()`);
    const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, c.st + "-" + c.id + "-retry.png"), Buffer.from(shot.data, "base64"));
    report.push({ st: c.st, id: c.id, entryOverflow, first, modal1, retryState, retryLayout, variantOK: retryState.hint.includes(c.expectVariant), second, modal2, errors: consoleEvents.slice() });
    console.log("[" + c.st + "] " + c.id, "variantOK=" + report.at(-1).variantOK, "firstPassed=" + !first.disabled, "secondPassed=" + !second.disabled, "retry=" + (modal1?.hasRetry && modal2?.hasRetry), "take=" + (modal1?.hasTake && modal2?.hasTake), "overflow=" + retryLayout.hOverflow, "occl=" + retryLayout.occluded, "errors=" + consoleEvents.length);
  }
} finally {
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(report, null, 2));
  chrome.kill();
}
