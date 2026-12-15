import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const file = fs.readdirSync(ROOT).find(f => /^数学发明家-第19站-.*分层操作版\.html$/.test(f));
const port = 9752, profile = path.join(ROOT, "chrome-verify/inspect-profile");
fs.rmSync(profile, { recursive: true, force: true });
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--allow-file-access-from-files", "--hide-scrollbars", "--window-size=375,667", "--force-device-scale-factor=2", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", () => {});
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function httpJson(url) { for (let i = 0; i < 100; i++) { try { return await (await fetch(url)).json(); } catch { await sleep(200); } } throw new Error("chrome"); }
class CDP { constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } }; }); } async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => rej(new Error("timeout")), 10000); }); } }
let cdp;
try {
  const tabs = await httpJson(`http://127.0.0.1:${port}/json`), page = tabs.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl); await cdp.ready;
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  const url = "file://" + encodeURI(path.join(ROOT, file)).replace(/#/g, "%23");
  await cdp.send("Page.navigate", { url }); await sleep(900);
  const ev = await cdp.send("Runtime.evaluate", { returnByValue: true, awaitPromise: true, expression: `(() => {
    localStorage.clear();
    document.querySelector('.station[data-id="abs"]').click();
    return new Promise(r => setTimeout(() => {
      const info = {};
      for(const sel of ['.panel','.readout','.box-row','.bigbox','.chip-row']){
        const e=document.querySelector(sel); if(!e){ info[sel]=null; continue; }
        const b=e.getBoundingClientRect(); const cs=getComputedStyle(e);
        info[sel]={top:b.top,bottom:b.bottom,left:b.left,right:b.right,borderTop:cs.borderTop,height:b.height};
      }
      const lineY = document.querySelector('.box-row').getBoundingClientRect().top;
      info.stack = document.elementsFromPoint(187, lineY-1).slice(0,8).map(e=>e.tagName+'.'+String(e.className.baseVal??e.className));
      r(info);
    }, 600));
  })()` });
  console.log(JSON.stringify(ev.result.value, null, 2));
} finally { chrome.kill(); }
