import { spawn } from "node:child_process";
import fs from "node:fs";

const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const PORT = 9666;
const PROFILE = "/Users/xh/Documents/data/trae_work/数学发明家/chrome-verify/tmp-report-profile";
fs.rmSync(PROFILE, { recursive: true, force: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--allow-file-access-from-files", "about:blank"],
  { stdio: ["ignore", "ignore", "ignore"] });
async function httpJson(url, method = "GET") {
  for (let i = 0; i < 80; i++) { try { const r = await fetch(url, { method }); return await r.json(); } catch { await sleep(200); } }
  throw new Error("cdp down");
}
class CDP {
  constructor(u) { this.ws = new WebSocket(u); this.id = 0; this.pending = new Map();
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej;
      this.ws.onmessage = ev => { const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("timeout " + method)); } }, 15000); }); }
}
async function ev(cdp, expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { error: JSON.stringify(r.exceptionDetails).slice(0, 300) };
  return r.result.value;
}
const t = await httpJson(`http://127.0.0.1:${PORT}/json/new?about:blank`, "PUT");
const cdp = new CDP(t.webSocketDebuggerUrl);
await cdp.ready;
await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await cdp.send("Page.navigate", { url: "file://" + encodeURI("/Users/xh/Documents/data/trae_work/数学发明家/数学发明家-验收报告.html") });
await sleep(1500);
console.log("ready", await ev(cdp, "document.readyState"));
console.log("rows", await ev(cdp, "document.querySelectorAll('table')[0].querySelectorAll('tbody tr').length"));
console.log("imgs", await ev(cdp, "({total:document.images.length, broken:[...document.images].filter(i=>!i.complete||i.naturalWidth===0).map(i=>i.src)})"));
console.log("badges", await ev(cdp, "({pass:document.querySelectorAll('.badge.pass').length, fail:document.querySelectorAll('.badge.fail').length, miss:document.querySelectorAll('.badge.miss').length})"));
console.log("scrollW", await ev(cdp, "({sw:document.documentElement.scrollWidth, iw:innerWidth, sh:document.documentElement.scrollHeight})"));
// 截取顶部与问题区
async function shot(name, clip) {
  const r = await cdp.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) });
  fs.writeFileSync(`/Users/xh/Documents/data/trae_work/数学发明家/chrome-verify/${name}`, Buffer.from(r.data, "base64"));
}
await shot("report-full.png");
const ty = await ev(cdp, "Math.round(document.querySelectorAll('table')[0].getBoundingClientRect().top + scrollY)");
await ev(cdp, `window.scrollTo(0, ${ty - 60})`);
await sleep(400);
await shot("report-table.png");
const y = await ev(cdp, "Math.round(document.querySelector('#issues').getBoundingClientRect().top + scrollY)");
await ev(cdp, `window.scrollTo(0, ${y})`);
await sleep(400);
await shot("report-issues.png");
chrome.kill("SIGKILL");
process.exit(0);
