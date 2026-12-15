import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/*
 * 只测量每关可拖拽元素热区，不做任何拖拽。
 * node audit-hit-areas.mjs <stationNo> [--port=9801]
 * 输出 chrome-verify/ops-verify/<NN>/hit-areas.json
 */
const CHROME = process.env.CHROME_PATH || "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const args = process.argv.slice(2);
const stationNo = (args.find(a => /^\d{2}$/.test(a)) || "01").padStart(2, "0");
const PORT = +(args.find(a => a.startsWith("--port="))?.split("=")[1] || (9800 + +stationNo));
const OUT = path.join(ROOT, "chrome-verify/ops-verify", stationNo);
const PROFILE = path.join(ROOT, "chrome-verify/ops-profiles", "audit-" + stationNo);
const FILE = fs.readdirSync(ROOT).find(f => new RegExp(`^数学发明家-第${stationNo}站-.*分层操作版\\.html$`).test(f));
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage",
  "--allow-file-access-from-files", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });

async function httpJson(url) { for (let i = 0; i < 100; i++) { try { return await (await fetch(url)).json(); } catch { await sleep(200); } } throw new Error("cdp"); }
class CDP {
  constructor(u) { this.ws = new WebSocket(u); this.id = 0; this.p = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && this.p.has(m.id)) { const { resolve, reject } = this.p.get(m.id); this.p.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((resolve, reject) => { this.p.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.p.has(id)) { this.p.delete(id); reject(new Error("timeout " + method)); } }, 20000); }); }
}
let cdp;
const ev = async (expression) => { const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }); if (r.exceptionDetails) return { __error: JSON.stringify(r.exceptionDetails).slice(0, 300) }; return r.result.value; };
async function waitLoad() { for (let i = 0; i < 120; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); } await sleep(350); }
const url = "file://" + encodeURI(path.join(ROOT, FILE));

async function main() {
  await httpJson(`http://127.0.0.1:${PORT}/json/version`);
  const t = (await httpJson(`http://127.0.0.1:${PORT}/json`)).find(x => x.type === "page");
  cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, screenWidth: 375, screenHeight: 667 });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await cdp.send("Page.navigate", { url }); await waitLoad();
  const ids = await ev("[...document.querySelectorAll('.station')].map(b=>b.dataset.id)");
  const out = {};
  for (const id of ids) {
    await ev(`document.querySelector('.station[data-id="${id}"]').click()`);
    await sleep(500);
    const data = await ev(`(() => {
      const out = [], seen = new Set();
      document.querySelectorAll('#app *').forEach(el => {
        let cs; try { cs = getComputedStyle(el); } catch(e) { return; }
        if(cs.display==='none' || cs.visibility==='hidden') return;
        const cur = cs.cursor, cls = String(el.className.baseVal ?? el.className);
        // 只测真正的拖拽把手；.hcell/.tseg 是整块表面的涂色/扫动目标，不是拖拽元素
        const hit = /(^|\\s)(hit|svg-piece)(\\s|$)/i.test(cls)
          || (el.tagName === 'INPUT' && el.type === 'range');
        const cursorDrag = ['grab','grabbing','ew-resize','ns-resize','nwse-resize','nesw-resize','move','col-resize','row-resize'].includes(cur);
        // 只保留最外层 cursor 拖拽元素，跳过 SVG 子节点继承的同一个 cursor
        let inherited = false;
        if(cursorDrag && el.parentElement){
          try { inherited = getComputedStyle(el.parentElement).cursor === cur; } catch(e) {}
        }
        if(!hit && (!cursorDrag || inherited)) return;
        const b = el.getBoundingClientRect();
        let w=b.width, h=b.height;
        if(el.ownerSVGElement && el.getBBox){
          try { const bb=el.getBBox();
            const sw=Math.max(0, ...[...el.querySelectorAll('*')].map(c=>parseFloat(getComputedStyle(c).strokeWidth)||0));
            w=bb.width+sw; h=bb.height+sw;
          } catch(e){}
        }
        if(w<0.5||h<0.5) return;
        const key=[el.tagName,cls,Math.round(b.left),Math.round(b.top),Math.round(w),Math.round(h)].join('|');
        if(seen.has(key)) return; seen.add(key);
        out.push({tag:el.tagName,id:el.id||'',cls,w:+w.toFixed(1),h:+h.toFixed(1),cursor:cur,
          text:(el.textContent||'').trim().slice(0,20)});
      });
      return out;
    })()`);
    const valid = (data || []).filter(d => !d.__error);
    const min = valid.length ? valid.reduce((m, d) => Math.min(d.w, d.h) < Math.min(m.w, m.h) ? d : m, valid[0]) : null;
    out[id] = { min, count: valid.length, all: valid };
    console.error(`[${stationNo}] ${id}: ${valid.length} candidates, min=${min ? min.w + "x" + min.h : "-"}`);
    await ev("document.querySelector('#backBtn')?.click()");
    await sleep(300);
  }
  fs.writeFileSync(path.join(OUT, "hit-areas.json"), JSON.stringify(out, null, 2));
  chrome.kill("SIGTERM");
  process.exit(0);
}
main().catch(e => { console.error(e); try { chrome.kill("SIGTERM"); } catch {} process.exit(1); });
