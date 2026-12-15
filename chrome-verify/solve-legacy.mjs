import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// 26–29 旧结构解题探测：尝试滑块枚举 + seg 组合 + 图内网格拖拽，找到每关的解锁方式。
// 只读站点文件，操作在浏览器内完成。输出候选配方 JSON。
const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const PORT = 9881;
const PROFILE = `/tmp/solve-legacy-${Date.now()}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });

async function http(u) { for (let i = 0; i < 80; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 8000); }); }
}
let cdp;
const ev = async expression => { const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
const unlocked = async () => await ev(`(() => { const b=document.querySelector('#mainBtn'); return !!b && !b.disabled; })()`);

async function clickSel(sel) {
  const r = await ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; el.scrollIntoView({block:'center'}); const b=el.getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
  if (!r) return false;
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(40);
  return true;
}
async function setRangeByTouch(sel, value) {
  const info = await ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; el.scrollIntoView({block:'center'}); const b=el.getBoundingClientRect(); const min=+el.min||0,max=+el.max||100,v=+el.value; const pad=9; const sx=b.left+pad+(v-min)/(max-min)*(b.width-pad*2); const tx=b.left+pad+(${+value}-min)/(max-min)*(b.width-pad*2); const sy=b.top+b.height/2; return {sx,sy,tx,ty:sy}; })()`);
  if (!info) return false;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: info.sx, y: info.sy, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  const n = 12;
  for (let i = 1; i <= n; i++) { const t = i / n; await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: info.sx + (info.tx - info.sx) * t, y: info.sy, id: 1, radiusX: 8, radiusY: 8, force: 1 }] }); await sleep(14); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(60);
  return true;
}
async function dragTouch(from, to, steps = 14) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  for (let i = 1; i <= steps; i++) { const t = i / steps; await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, id: 1, radiusX: 8, radiusY: 8, force: 1 }] }); await sleep(14); }
  await sleep(40);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(120);
}

async function solveCurrent() {
  if (await unlocked()) return { method: "already" };
  // 1) 滑块枚举（真实触摸）
  const ranges = await ev(`[...document.querySelectorAll('#stageInner input[type=range]')].map(r=>({id:r.id,min:+r.min,max:+r.max,step:+r.step||1,value:+r.value}))`);
  for (const rg of ranges) {
    const n = Math.min(200, Math.round((rg.max - rg.min) / rg.step));
    for (let i = 0; i <= n; i++) {
      const v = +(rg.min + i * rg.step).toFixed(4);
      await setRangeByTouch("#" + rg.id, v);
      if (await unlocked()) return { method: "range", id: rg.id, value: v };
    }
  }
  // 2) seg 组合（最多 3 次点击）
  const segCount = await ev(`document.querySelectorAll('#stageInner .seg').length`);
  if (segCount) {
    const seqs = [[]];
    for (let i = 0; i < segCount; i++) seqs.push([i]);
    for (let i = 0; i < segCount; i++) for (let j = 0; j < segCount; j++) if (i !== j) seqs.push([i, j]);
    for (let i = 0; i < segCount; i++) for (let j = 0; j < segCount; j++) for (let k = 0; k < segCount; k++) if (i !== j && j !== k && i !== k) seqs.push([i, j, k]);
    for (const seq of seqs) {
      // 先重置选择到状态 0（点击第一个两次模拟），再按序列点
      for (const idx of seq) { await clickSel(`#stageInner .seg:nth-of-type(${idx + 1})`).catch(() => {}); }
      // 上面 nth-of-type 不可靠，改用 JS 取索引坐标
      if (await unlocked()) return { method: "seg", seq };
    }
  }
  // 3) 图内网格拖拽：找到 svg，扫描可拖点的多个位置
  const svgInfo = await ev(`(() => {
    const svg=document.querySelector('#stageInner svg'); if(!svg) return null;
    svg.scrollIntoView({block:'center'}); const b=svg.getBoundingClientRect();
    return {left:b.left,top:b.top,width:b.width,height:b.height};
  })()`);
  if (svgInfo) {
    // 常见控制点：扫描画布内网格起点，拖到另一网格点
    const gx = 10, gy = 8;
    for (let ax = 1; ax < gx; ax++) for (let ay = 1; ay < gy; ay++) {
      const from = { x: svgInfo.left + svgInfo.width * ax / gx, y: svgInfo.top + svgInfo.height * ay / gy };
      // 只拖到若干目标方向，减少次数
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 0], [0, -1]]) {
        const to = { x: Math.max(svgInfo.left + 4, Math.min(svgInfo.left + svgInfo.width - 4, from.x + dx * svgInfo.width / gx)), y: Math.max(svgInfo.top + 4, Math.min(svgInfo.top + svgInfo.height - 4, from.y + dy * svgInfo.height / gy)) };
        if (Math.hypot(to.x - from.x, to.y - from.y) < 8) continue;
        await dragTouch(from, to);
        if (await unlocked()) return { method: "svgdrag", from: { ax, ay }, to: { dx, dy } };
      }
    }
  }
  return null;
}

const out = {};
try {
  await http(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });

  for (const n of ["26", "27", "28", "29"]) {
    const file = fs.readdirSync(ROOT).find(f => new RegExp(`^数学发明家-第${n}站-`).test(f) && !/分层操作版/.test(f));
    const url = "file://" + encodeURI(path.join(ROOT, file));
    await cdp.send("Page.navigate", { url });
    for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
    await ev("localStorage.clear()");
    await cdp.send("Page.reload");
    for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
    await sleep(400);
    const ids = await ev("window.__mathStation.levels");
    out[n] = {};
    for (const id of ids) {
      await cdp.send("Page.navigate", { url });
      for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
      await ev(`window.__mathStation.openLevel(${JSON.stringify(id)})`);
      await sleep(350);
      const goal = await ev(`document.querySelector('.goal')?.innerText||''`);
      const t0 = Date.now();
      let recipe = null;
      try { recipe = await solveCurrent(); } catch (e) { recipe = { error: e.message.slice(0, 200) }; }
      out[n][id] = { goal, recipe, ms: Date.now() - t0 };
      console.error(`[${n}/${id}] ${recipe ? JSON.stringify(recipe) : "UNSOLVED"} (${Date.now() - t0}ms) goal=${goal}`);
    }
  }
  fs.writeFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/legacy-recipes.json"), JSON.stringify(out, null, 2));
  console.log("done");
} catch (e) { console.error("ERR", e.message); process.exitCode = 1; }
finally { await sleep(200); chrome.kill("SIGKILL"); setTimeout(() => process.exit(process.exitCode || 0), 300); }
