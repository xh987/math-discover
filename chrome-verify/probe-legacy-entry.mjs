import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// 26–29 进入状态探针：检查每关进入时是否“未达标”、圆点数、滑块/seg/可拖点、console 错误。
const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const PORT = 9895;
const PROFILE = `/tmp/probe-legacy-entry-${Date.now()}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });

async function http(u) { for (let i = 0; i < 80; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 8000); }); }
}
let cdp;
const ev = async expression => { const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
const consoleEvents = [];

async function checkStation(n) {
  const file = fs.readdirSync(ROOT).find(f => new RegExp(`^数学发明家-第${n}站-`).test(f) && !/分层操作版/.test(f));
  const url = "file://" + encodeURI(path.join(ROOT, file));
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await ev("localStorage.clear()");
  await cdp.send("Page.reload");
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(400);
  const ids = await ev("window.__mathStation.levels");
  const result = { station: n, file, levels: [], consoleErrors: consoleEvents.slice() };
  for (const id of ids) {
    await ev(`window.__mathStation.openLevel(${JSON.stringify(id)})`);
    await sleep(350);
    const info = await ev(`(() => {
      const q=s=>document.querySelector(s);
      const btn=q('#mainBtn');
      const fb=q('#feedback');
      const stage=q('#stageInner');
      return {
        btnDisabled: btn?!!btn.disabled:null,
        btnText: btn?(btn.innerText||'').trim():'',
        feedback: fb?(fb.innerText||'').trim():'',
        feedbackGood: fb?fb.classList.contains('good'):false,
        rounds: [...document.querySelectorAll('.rounds i')].map(i=>i.className),
        overlay: !!q('#overlay.show') || !!q('.completion'),
        scrollW: document.scrollingElement.scrollWidth,
        innerW: window.innerWidth,
        ranges: [...document.querySelectorAll('#stageInner input[type=range]')].map(r=>({id:r.id,value:r.value})),
        segs: document.querySelectorAll('#stageInner .seg').length,
        goal: (q('.goal')?.innerText||'').trim()
      };
    })()`);
    result.levels.push({ id, ...info });
  }
  return result;
}

try {
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  cdp.ws.addEventListener("message", ev => { const m = JSON.parse(ev.data); if (m.method === "Runtime.exceptionThrown") consoleEvents.push({ kind: "exception", text: JSON.stringify(m.params.exceptionDetails).slice(0, 300) }); if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleEvents.push({ kind: "console.error", text: JSON.stringify(m.params.args).slice(0, 300) }); });

  const out = [];
  for (const n of ["26", "27", "28", "29"]) {
    const r = await checkStation(n);
    out.push(r);
    console.error(`[${n}] ` + r.levels.map(l => `${l.id}:${l.btnDisabled ? "锁" : "解锁!"}/${l.rounds.length}轮`).join(" | "));
  }
  fs.mkdirSync(path.join(ROOT, "chrome-verify/acceptance-11-34"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/legacy-entry-probe.json"), JSON.stringify(out, null, 2));
  console.log("done");
} catch (e) { console.error("ERR", e.message); process.exitCode = 1; }
finally { await sleep(200); chrome.kill("SIGKILL"); setTimeout(() => process.exit(process.exitCode || 0), 300); }
