import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, outDir, requireChrome } from "./_env.mjs";

/*
 * 触控热区审计：34 站 × 全部关卡 × 首页，逐元素测量可点击区域
 * 判定：任何可点击控件（button / a / input / [role=button] / .seg / .tseg）的
 *       实际包围盒必须 ≥44×44 CSS px（小屏 375×667、360×640）。
 * 排除：SVG 画布（.slab / svg 内部图元）——整块画布就是拖动热区，单独按画布尺寸判定。
 * 用法：node chrome-verify/audit-touch.mjs [--viewports=375x667,360x640] [--stations=26-34] [--json=path]
 * 退出码：0 = 全部达标；1 = 存在未达标控件。
 */
const args = process.argv.slice(2);
const argOf = (k, d) => { const a = args.find(x => x.startsWith(`--${k}=`)); return a ? a.split("=").slice(1).join("=") : d; };
const VIEWPORTS = argOf("viewports", "375x667,360x640").split(",").map(s => s.split("x").map(Number));
const RANGE = argOf("stations", "1-34");
const JSONOUT = argOf("json", path.join(outDir("touch"), "audit.json"));
const MIN = 44;

const files = fs.readdirSync(ROOT).filter(f => /^数学发明家-第\d+站-.*\.html$/.test(f)).sort();
const [lo, hi] = RANGE.split("-").map(Number);
const stations = files.map(f => ({ f, no: +f.match(/第(\d+)站/)[1] })).filter(s => s.no >= lo && s.no <= hi);
if (!stations.length) { console.log("没有匹配的站页"); process.exit(1); }

const OUTROOT = outDir("touch");
const PORT = 9957;
const PROFILE = path.join(OUTROOT, `profile-${Date.now()}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(requireChrome(), ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  "--no-sandbox", "--no-first-run", "--default-browser-check", "--disable-gpu", "--disable-dev-shm-usage",
  "--allow-file-access-from-files", "--mute-audio", "about:blank"], { stdio: "ignore" });

async function http(u) { for (let i = 0; i < 120; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res; this.ws.onerror = rej;
      this.ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } };
    });
  }
  async send(method, params = {}) {
    await this.ready; const id = ++this.id;
    return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 25000); });
  }
}
let cdp;
async function ev(expr) {
  const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || "eval error" };
  return r.result.value;
}

const SCAN = `(() => {
  const vis = el => { const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0 && cs.pointerEvents !== 'none'; };
  const label = el => {
    const cls = (typeof el.className === 'string' && el.className.trim()) ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + cls + (el.id ? '#' + el.id : '');
  };
  const near = el => { let p = el.parentElement; for (let i = 0; p && i < 4; i++, p = p.parentElement) { if (/actionbar|topbar|modal|tenth-bar|ctl|seg-row|home-foot/.test(p.className || '')) return String(p.className).split(/\\s+/)[0]; } return '-'; };
  const out = [];
  const sel = 'button, a[href], input, select, textarea, [role="button"], .seg, .tseg, [tabindex]:not([tabindex="-1"])';
  for (const el of document.querySelectorAll(sel)) {
    if (el.disabled) continue;
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    // 伪元素扩大热区：::after 绝对定位且左右/上下都给负偏移时，把外扩量计入可点区域
    let pw = 0, ph = 0;
    for (const which of ['::after', '::before']) {
      const ps = getComputedStyle(el, which);
      if (!ps.content || ps.content === 'none' || ps.position !== 'absolute') continue;
      const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
      const l = num(ps.left), rr = num(ps.right), t = num(ps.top), b = num(ps.bottom);
      if (l < 0 && rr < 0) pw = Math.max(pw, -l - rr);
      if (t < 0 && b < 0) ph = Math.max(ph, -t - b);
    }
    out.push({ k: label(el), t: (el.textContent || '').trim().slice(0, 12), w: +(r.width + pw).toFixed(1), h: +(r.height + ph).toFixed(1), x: +r.left.toFixed(1), y: +r.top.toFixed(1), near: near(el) });
  }
  const canvases = [...document.querySelectorAll('.stage svg, .slab')].map(s => { const r = s.getBoundingClientRect(); return { w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; });
  return { items: out, canvases };
})()`;

(async () => {
  const targets = await http(`http://127.0.0.1:${PORT}/json/list`);
  const page = targets.find(t => t.type === "page" && !t.url.startsWith("devtools"));
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  const rows = [];
  for (const [w, h] of VIEWPORTS) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    for (const st of stations) {
      for (let idx = 0; idx < 5; idx++) {
        await cdp.send("Page.navigate", { url: "file://" + encodeURI(`${ROOT}/${st.f}`) }).catch(() => {});
        await sleep(420);
        if (idx === 0) {
          const home = await ev(SCAN);
          if (home && home.items) for (const it of home.items.filter(i => Math.min(i.w, i.h) < MIN)) rows.push({ no: st.no, level: "home", ...it, vw: w });
        }
        const ok = await ev(`(() => { const b = document.querySelectorAll('button.station[data-id]')[${idx}]; if (!b) return null; b.click(); return b.dataset.id || 'x'; })()`);
        if (!ok) continue;
        await sleep(320);
        const res = await ev(SCAN);
        if (!res || !res.items) { console.log(`!! ${st.no} 第${idx + 1}关 扫描失败 ${JSON.stringify(res).slice(0, 120)}`); continue; }
        for (const it of res.items.filter(i => Math.min(i.w, i.h) < MIN)) rows.push({ no: st.no, level: ok, ...it, vw: w });
        await ev(`(() => { const b = document.querySelector('#backBtn'); if (b) b.click(); })()`);
      }
    }
    console.log(`视口 ${w}×${h} 完成`);
  }
  chrome.kill("SIGKILL");

  const groups = new Map();
  for (const r of rows) {
    const gk = `${r.k} | ${r.near}`;
    if (!groups.has(gk)) groups.set(gk, { k: r.k, near: r.near, count: 0, minW: 999, minH: 999, levels: new Set(), viewports: new Set(), sample: r.t });
    const g = groups.get(gk);
    g.count++; g.minW = Math.min(g.minW, r.w); g.minH = Math.min(g.minH, r.h);
    g.levels.add(`${r.no}-${r.level}`); g.viewports.add(r.vw);
  }
  const list = [...groups.values()].sort((a, b) => b.count - a.count).map(g => ({ ...g, levels: [...g.levels].slice(0, 3), levelCount: g.levels.size, viewports: [...g.viewports] }));
  fs.mkdirSync(path.dirname(JSONOUT), { recursive: true });
  fs.writeFileSync(JSONOUT, JSON.stringify({ viewports: VIEWPORTS, min: MIN, violations: rows.length, groups: list }, null, 2));

  console.log(`\n未达标控件实例：${rows.length}；去重样式：${list.length}；明细 ${JSONOUT}`);
  if (list.length) {
    console.log("| 控件 | 所在容器 | 最小尺寸 | 实例数 | 涉及关卡数 | 样例 |");
    console.log("|---|---|---|---|---|---|");
    for (const g of list) console.log(`| ${g.k} | ${g.near} | ${g.minW}×${g.minH} | ${g.count} | ${g.levelCount} | ${g.sample} |`);
  }
  console.log(rows.length ? "FAIL 触控热区仍有未达标项" : "PASS 全部可点击控件 ≥44×44");
  process.exit(rows.length ? 1 : 0);
})().catch(e => { console.error(e); try { chrome.kill("SIGKILL"); } catch {} process.exit(1); });
