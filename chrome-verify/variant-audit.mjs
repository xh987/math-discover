import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME = process.env.CHROME_PATH || "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/variant-audit");
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sts = ["17", "18", "19"];
const files = Object.fromEntries(sts.map(n => [n, fs.readdirSync(ROOT).find(f => new RegExp(`^(?:数学发明家-)?第${n}站-.*分层操作版\\.html$`).test(f))]));
const cfgs = Object.fromEntries(sts.map(n => [n, JSON.parse(fs.readFileSync(path.join(ROOT, `chrome-verify/ops-configs/${n}.json`), "utf8"))]));

const port = 9751, profile = path.join(ROOT, "chrome-verify/variant-profile");
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "--hide-scrollbars", "--window-size=375,667", "--force-device-scale-factor=2", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", () => {});
async function httpJson(url) { for (let i = 0; i < 100; i++) { try { return await (await fetch(url)).json(); } catch { await sleep(200); } } throw new Error("chrome"); }
class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.handlers = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else if (m.method && this.handlers.has(m.method)) this.handlers.get(m.method).forEach(h => h(m.params)); }; }); }
  on(m, fn) { if (!this.handlers.has(m)) this.handlers.set(m, []); this.handlers.get(m).push(fn); }
  async send(method, params = {}, timeout = 20000) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("timeout " + method)); } }, timeout); }); }
}
let cdp, consoleEvents = [];
async function evaluate(expression) { const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true }); if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || "eval" }; return r.result.value; }
async function waitLoad() { for (let i = 0; i < 100; i++) { try { if (await evaluate("document.readyState") === "complete") break; } catch {} await sleep(80); } await sleep(350); }
async function clickSel(sel) { const r = await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`); if (!r || r.__error) throw new Error("missing " + sel); await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y }); await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 }); await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 }); await sleep(120); }
async function touchDrag(from, to) { const steps = 14; await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] }); await sleep(35); for (let i = 1; i <= steps; i++) { const t = i / steps, e = t * t * (3 - 2 * t); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, id: 1, radiusX: 8, radiusY: 8, force: 1 }] }); await sleep(16); } await sleep(40); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await sleep(320); }
async function pointOf(spec) { if (typeof spec === "string") return await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(spec)}); if(!e) return null; e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`); return await evaluate(`(() => { const svg=document.querySelector('.board-svg'); svg.scrollIntoView({block:'center'}); const p=svg.createSVGPoint(); p.x=${spec[0]}; p.y=${spec[1]}; const s=p.matrixTransform(svg.getScreenCTM()); return {x:s.x,y:s.y}; })()`); }
async function runActions(actions) { for (const a of actions) { if (a.type === "wait") { await sleep(a.ms); continue; } if (a.type === "range") { const r = await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(a.sel)}); e.scrollIntoView({block:'center'}); const b=e.getBoundingClientRect(); const p=(e.value-e.min)/(e.max-e.min); return {x:b.left+p*b.width,y:b.top+b.height/2, b:{left:b.left,top:b.top,width:b.width,height:b.height}, min:+e.min,max:+e.max}; })()`); const tx = r.b.left + (a.value - r.min) / (r.max - r.min) * r.b.width; await touchDrag({ x: r.x, y: r.y }, { x: tx, y: r.y }); continue; } const from = await pointOf(a.fromSel); const to = await pointOf(a.toSel || a.to); await touchDrag(from, to); } }

const report = [];
try {
  const tabs = await httpJson(`http://127.0.0.1:${port}/json`), page = tabs.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl); await cdp.ready;
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
  cdp.on("Runtime.consoleAPICalled", p => { if (["error", "warning"].includes(p.type)) consoleEvents.push(p.type + ": " + p.args.map(a => a.value ?? a.description ?? "").join(" ")); });
  cdp.on("Runtime.exceptionThrown", p => consoleEvents.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text)));
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });

  for (const st of sts) {
    const url = "file://" + encodeURI(path.join(ROOT, files[st])).replace(/#/g, "%23");
    await cdp.send("Page.navigate", { url }); await waitLoad();
    await evaluate("localStorage.clear()"); await cdp.send("Page.reload", { ignoreCache: true }); await waitLoad();
    for (const [id, conf] of Object.entries(cfgs[st].levels)) {
      consoleEvents = [];
      await cdp.send("Page.navigate", { url }); await waitLoad();
      await evaluate(`document.querySelector('.station[data-id="${id}"]').click()`); await sleep(450);
      await runActions(conf.actions);
      const done = await evaluate(`!document.querySelector('#mainBtn').disabled`);
      if (!done) { report.push({ st, id, error: "V0 未完成" }); continue; }
      await clickSel("#mainBtn"); await sleep(450);
      const hasRetry = await evaluate(`!!document.querySelector('#compRetry')`);
      if (!hasRetry) { report.push({ st, id, error: "无重试按钮" }); continue; }
      await clickSel("#compRetry"); await sleep(450);
      const layout = await evaluate(`(() => {
        const sc = document.querySelector('.level-scroll');
        const fb = document.querySelector('#feedback').getBoundingClientRect();
        const ab = document.querySelector('.actionbar').getBoundingClientRect();
        const svg = document.querySelector('.board-svg');
        let clipped = [];
        if(svg){
          const sr = svg.getBoundingClientRect();
          document.querySelectorAll('svg g').forEach(g => {
            if(getComputedStyle(g).cursor !== 'grab') return;
            const b = g.getBoundingClientRect();
            if(b.width && (b.left < sr.left-1 || b.right > sr.right+1 || b.top < sr.top-1 || b.bottom > sr.bottom+1)) clipped.push(g.id || 'g');
          });
        }
        return { hOverflow: document.documentElement.scrollWidth>375 || sc.scrollWidth>375, occluded: fb.bottom>ab.top+1, scrollH: sc.scrollHeight, clientH: sc.clientHeight, clipped };
      })()`);
      const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      fs.writeFileSync(path.join(OUT, `${st}-${id}-v1.png`), Buffer.from(shot.data, "base64"));
      report.push({ st, id, layout, errors: consoleEvents.slice() });
      console.log(`[${st}] ${id}`, "overflow=" + layout.hOverflow, "occl=" + layout.occluded, "clipped=" + (layout.clipped||[]).join(","), "errors=" + consoleEvents.length);
    }
  }
} finally {
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(report, null, 2));
  chrome.kill();
}
