import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// 只读探针：读取 26–29 站每关轮数、控件类型、可拖点数量。不修改任何站点文件。
const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const PORT = 9871;
const PROFILE = `/tmp/probe-legacy-${Date.now()}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });

async function http(u) { for (let i = 0; i < 80; i++) { try { const r = await fetch(u); return await r.json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 8000); }); }
}
const ev = async (cdp, expression) => { const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };

const out = {};
try {
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(t => t.type === "page");
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });

  for (const n of ["26", "27", "28", "29"]) {
    const file = fs.readdirSync(ROOT).find(f => new RegExp(`^数学发明家-第${n}站-`).test(f) && !/分层操作版/.test(f));
    const url = "file://" + encodeURI(path.join(ROOT, file));
    await cdp.send("Page.navigate", { url });
    for (let i = 0; i < 100; i++) { try { if (await ev(cdp, "document.readyState") === "complete") break; } catch {} await sleep(80); }
    await ev(cdp, "localStorage.clear()");
    await cdp.send("Page.reload");
    for (let i = 0; i < 100; i++) { try { if (await ev(cdp, "document.readyState") === "complete") break; } catch {} await sleep(80); }
    await sleep(400);
    const ids = await ev(cdp, "window.__mathStation.levels");
    const levels = [];
    for (const id of ids) {
      await ev(cdp, `window.__mathStation.openLevel(${JSON.stringify(id)})`);
      await sleep(300);
      const info = await ev(cdp, `(() => {
        const q=s=>document.querySelector(s);
        const svg=q('#stageInner svg');
        const grab=[...document.querySelectorAll('#stageInner *')].filter(el=>{
          const cs=getComputedStyle(el); return cs.cursor==='grab'||cs.cursor==='grabbing';
        }).map(el=>({tag:el.tagName,id:el.id,cls:String(el.className.baseVal??el.className),cursor:getComputedStyle(el).cursor}));
        return {
          rounds:(q('.rounds')?.children||[]).length,
          ranges:document.querySelectorAll('#stageInner input[type=range]').map?0:[...document.querySelectorAll('#stageInner input[type=range]')].map(r=>({id:r.id,min:r.min,max:r.max,step:r.step,value:r.value})),
          segs:[...document.querySelectorAll('#stageInner .seg')].map(s=>(s.innerText||s.textContent||'').trim()),
          grab,
          svgViewBox:svg?svg.getAttribute('viewBox'):null,
          goal:(q('.goal')?.innerText||'').trim(),
          missionTitle:(q('.mission h2')?.textContent||'').trim()
        };
      })()`);
      levels.push({ id, ...info });
    }
    out[n] = { file, levels };
    console.error(`[${n}] ` + levels.map(l => `${l.id}:${l.rounds}轮/${l.ranges.length}滑块/${l.segs.length}段/${l.grab.length}拖`).join(" | "));
  }
  fs.writeFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/probe-legacy.json"), JSON.stringify(out, null, 2));
  console.log("done");
} catch (e) { console.error("ERR", e.message); process.exitCode = 1; }
finally { await sleep(200); chrome.kill("SIGKILL"); setTimeout(() => process.exit(process.exitCode || 0), 300); }
