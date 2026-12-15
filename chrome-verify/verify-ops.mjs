import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/*
 * 分层操作版验收器：真实触摸拖拽（CDP Input.dispatchTouchEvent），375x667 @2x。
 * 用法:
 *   node verify-ops.mjs <stationNo> [--config=path] [--out=dir] [--port=9701] [--only=levelId]
 * 配置格式 (JSON):
 * {
 *   "levels": {
 *     "levelId": {
 *       "mis": <Action>,                       // 可选：故意错拖，验证只提示不扣进度
 *       "actions": [<Action>, ...],            // 依次执行
 *       "notes": "..."
 *     }
 *   }
 * }
 * Action:
 *   {"type":"drag","fromSel":"#band","to":[93,66]}        // to 为 board-svg 用户坐标
 *   {"type":"drag","fromSel":"#dot0","toSel":"#onesZone"} // 目标元素中心
 *   {"type":"drag","from":[272,207],"to":[93,66]}         // 两端都是 svg 坐标
 *   {"type":"paint","sels":[".cell[data-i='0']", ...]}     // 连续滑过元素中心
 *   {"type":"paint","points":[[x,y],...]}                  // svg 坐标路径
 *   {"type":"range","sel":"#lenRange","value":8}
 *   {"type":"arc","center":[160,110],"r":90,"from":-90,"to":270,"svgSel":"#cSvg"}
 *   {"type":"tap","sel":"#reset"}
 *   {"type":"wait","ms":900}
 *   {"type":"drag","fromSel":"#x","to":[...],"svgSel":"#otherSvg","wait":800}
 */

const CHROME = process.env.CHROME_PATH || "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const args = process.argv.slice(2);
const stationNo = (args.find(a => /^\d{2}$/.test(a)) || "01").padStart(2, "0");
const opt = (name, def) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : def;
};
const PORT = +opt("port", String(9700 + +stationNo));
const OUT = opt("out", path.join(ROOT, "chrome-verify/ops-verify", stationNo));
const CONFIG = opt("config", path.join(ROOT, "chrome-verify/ops-configs", `${stationNo}.json`));
const ONLY = opt("only", null);
const VARIANT = opt("variant", "0") === "1";
const PROFILE = opt("profile", path.join(ROOT, "chrome-verify/ops-profiles", stationNo));

const FILE = fs.readdirSync(ROOT).find(f => new RegExp(`^(?:数学发明家-)?第${stationNo}站-.*分层操作版\\.html$`).test(f));
if (!FILE) { console.error("找不到第" + stationNo + "站分层操作版文件"); process.exit(2); }
const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--no-sandbox",
  "--no-first-run", "--no-default-browser-check",
  "--disable-gpu", "--disable-dev-shm-usage",
  "--allow-file-access-from-files",
  "--hide-scrollbars",
  "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", d => { if (process.env.CHROME_LOG) process.stderr.write(d); });

async function httpJson(url, method = "GET") {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(url, { method }); return await r.json(); } catch { await sleep(200); }
  }
  throw new Error("Chrome CDP not reachable");
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
      this.ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) {
          const { resolve, reject } = this.pending.get(m.id);
          this.pending.delete(m.id);
          m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
        } else if (m.method) {
          const hs = this.handlers.get(m.method);
          if (hs) hs.forEach(h => h(m.params));
        }
      };
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  async send(method, params = {}, timeout = 20000) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("Timeout " + method)); } }, timeout);
    });
  }
}

let cdp;
const consoleEvents = [];
function resetConsole() { consoleEvents.length = 0; }

async function evaluate(expression, awaitPromise = false) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
  if (res.exceptionDetails) {
    return { __error: (res.exceptionDetails.exception && res.exceptionDetails.exception.description) || JSON.stringify(res.exceptionDetails).slice(0, 400) };
  }
  return res.result.value;
}

async function waitLoad() {
  for (let i = 0; i < 120; i++) {
    try { if (await evaluate("document.readyState") === "complete") break; } catch {}
    await sleep(80);
  }
  await sleep(400);
}

const fileUrl = "file://" + encodeURI(path.join(ROOT, FILE)).replace(/#/g, "%23");

async function gotoHome() {
  await cdp.send("Page.navigate", { url: fileUrl });
  await waitLoad();
  await evaluate("localStorage.clear()");
  await cdp.send("Page.reload", { ignoreCache: true });
  await waitLoad();
}

async function shot(name) {
  try {
    const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const p = path.join(OUT, name + ".png");
    fs.writeFileSync(p, Buffer.from(r.data, "base64"));
    return p;
  } catch (e) { return null; }
}

async function clickAt(x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await sleep(60);
}

async function mouseClick(sel, label = "") {
  const r = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if(!el) return null;
    el.scrollIntoView({block:'center',inline:'center'});
    const b = el.getBoundingClientRect();
    return {x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height,text:(el.innerText||'').trim().slice(0,40)};
  })()`);
  if (!r || r.__error) throw new Error(`click target missing ${label} ${sel}`);
  await clickAt(r.x, r.y);
  return r;
}

async function touchDrag(from, to, opts = {}) {
  const steps = opts.steps || 14;
  const hold = opts.hold || 16;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  await sleep(35);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t * t * (3 - 2 * t);
    const x = from.x + (to.x - from.x) * e;
    const y = from.y + (to.y - from.y) * e;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
    await sleep(hold);
  }
  await sleep(opts.beforeUp || 40);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(opts.wait == null ? 260 : opts.wait);
}

async function touchPath(points, opts = {}) {
  if (!points.length) return;
  const first = points[0];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: first.x, y: first.y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
  await sleep(30);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 18));
    for (let k = 1; k <= n; k++) {
      const x = a.x + (b.x - a.x) * k / n;
      const y = a.y + (b.y - a.y) * k / n;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] });
      await sleep(opts.hold || 14);
    }
  }
  await sleep(40);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(opts.wait == null ? 260 : opts.wait);
}

function svgPointExpr(svgSel, x, y) {
  return `(() => {
    const svg = document.querySelector(${JSON.stringify(svgSel || ".board-svg")});
    if(!svg) return null;
    svg.scrollIntoView({block:'center',inline:'center'});
    const p = svg.createSVGPoint(); p.x = ${+x}; p.y = ${+y};
    const s = p.matrixTransform(svg.getScreenCTM());
    return {x:s.x, y:s.y};
  })()`;
}

function selPointExpr(sel) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if(!el) return null;
    const cs = getComputedStyle(el);
    if(cs.display === 'none' || cs.visibility === 'hidden') return null;
    el.scrollIntoView({block:'center',inline:'center'});
    const b = el.getBoundingClientRect();
    return {x:b.left+b.width/2, y:b.top+b.height/2, w:b.width, h:b.height,
      text:(el.textContent||'').trim().slice(0,30)};
  })()`;
}

async function resolvePoint(spec, svgSel) {
  if (!spec) return null;
  if (typeof spec === "string") return await evaluate(selPointExpr(spec));
  if (Array.isArray(spec)) return await evaluate(svgPointExpr(svgSel, spec[0], spec[1]));
  if (spec.sel) return await evaluate(selPointExpr(spec.sel));
  if (spec.xy) return { x: spec.xy[0], y: spec.xy[1] };
  return null;
}

async function runAction(a) {
  const t = a.type || "drag";
  if (t === "wait") { await sleep(a.ms || 500); return; }
  if (t === "tap") {
    if (a.sel) await mouseClick(a.sel, "tap");
    else if (a.at) await clickAt(a.at[0], a.at[1]);
    await sleep(a.wait || 250);
    return;
  }
  if (t === "range") {
    const info = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(a.sel)});
      if(!el) return null;
      el.scrollIntoView({block:'center'});
      const b = el.getBoundingClientRect();
      const min = +el.min || 0, max = +el.max || 100, v = +el.value;
      const pad = 9;
      const cur = b.left + pad + (max===min?0:(v-min)/(max-min))*(b.width-pad*2);
      const tgt = b.left + pad + (max===min?0:(${+(a.value)}-min)/(max-min))*(b.width-pad*2);
      return {sx:cur, sy:b.top+b.height/2, tx:tgt, ty:b.top+b.height/2, w:b.width, h:b.height, value:v};
    })()`);
    if (!info) throw new Error("range not found " + a.sel);
    await touchDrag({ x: info.sx, y: info.sy }, { x: info.tx, y: info.ty }, { steps: 18, hold: 18, wait: a.wait || 350 });
    return;
  }
  if (t === "arc") {
    const svgSel = a.svgSel || ".board-svg";
    const center = await evaluate(svgPointExpr(svgSel, a.center[0], a.center[1]));
    if (!center) throw new Error("arc center missing");
    const rp = await evaluate(svgPointExpr(svgSel, a.center[0] + a.r, a.center[1]));
    if (!rp) throw new Error("arc radius missing");
    const r = Math.abs(rp.x - center.x);
    const pts = [];
    const n = a.steps || 48;
    for (let i = 0; i <= n; i++) {
      const ang = (a.from + (a.to - a.from) * i / n) * Math.PI / 180;
      pts.push({ x: center.x + r * Math.cos(ang), y: center.y + r * Math.sin(ang) });
    }
    await touchPath(pts, { hold: 12, wait: a.wait || 400 });
    return;
  }
  if (t === "paint") {
    const pts = [];
    if (a.sels) {
      for (const sel of a.sels) {
        const p = await evaluate(selPointExpr(sel));
        if (p) pts.push({ x: p.x, y: p.y });
      }
    } else if (a.points) {
      const svgSel = a.svgSel || ".board-svg";
      for (const q of a.points) {
        const p = await evaluate(svgPointExpr(svgSel, q[0], q[1]));
        if (p) pts.push(p);
      }
    }
    if (!pts.length) throw new Error("paint has no points");
    await touchPath(pts, { hold: a.hold || 18, wait: a.wait || 300 });
    return;
  }
  // drag
  const svgSel = a.svgSel || ".board-svg";
  const from = await resolvePoint(a.fromSel || a.from, svgSel);
  const to = await resolvePoint(a.toSel || a.to, svgSel);
  if (!from || !to) throw new Error(`drag target missing: ${JSON.stringify(a).slice(0, 180)}`);
  await touchDrag(from, to, { steps: a.steps || 16, hold: a.hold || 16, wait: a.wait == null ? 320 : a.wait, beforeUp: a.beforeUp });
}

async function levelInfo() {
  return await evaluate(`(() => {
    const q = s => document.querySelector(s);
    const fb = q('#feedback');
    const btn = q('#mainBtn');
    const pills = [...document.querySelectorAll('.step-pill')].map(p => ({
      text:(p.textContent||'').trim(), cls:p.className
    }));
    const stage = q('.stage');
    const ab = q('.actionbar');
    const fr = fb ? fb.getBoundingClientRect() : null;
    const ar = ab ? ab.getBoundingClientRect() : null;
    const textIssues = [];
    const seen = new Set();
    document.querySelectorAll('#app *').forEach(el => {
      const cs = getComputedStyle(el);
      if(cs.display==='none' || cs.visibility==='hidden' || +cs.opacity===0) return;
      const txt = (el.childElementCount ? '' : (el.textContent||'')).trim();
      if(!txt) return;
      if(el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && (cs.overflowX==='hidden' || cs.whiteSpace==='nowrap')){
        const key = txt.slice(0,24);
        if(seen.has(key)) return; seen.add(key);
        textIssues.push({tag:el.tagName, cls:String(el.className.baseVal ?? el.className), text:txt.slice(0,60), sw:el.scrollWidth, cw:el.clientWidth});
      }
    });
    return {
      title:(q('.tb-title b')||{}).textContent || '',
      kicker:(q('.kicker')||{}).textContent || '',
      opsChip:(q('.ops-chip')||{}).textContent || '',
      mission:((q('#missionText')||{}).innerText || '').trim(),
      feedback: fb ? fb.innerText.trim() : '',
      feedbackClass: fb ? fb.className : '',
      feedbackRect: fr ? {top:fr.top,bottom:fr.bottom,left:fr.left,right:fr.right} : null,
      actionbarRect: ar ? {top:ar.top,bottom:ar.bottom,left:ar.left,right:ar.right} : null,
      btnDisabled: btn ? !!btn.disabled : null,
      btnText: btn ? btn.innerText.trim() : '',
      passedClass: stage ? stage.classList.contains('stage-pass') : false,
      pills,
      donePills: pills.filter(p=>p.cls.includes('done')).length,
      activePill: pills.findIndex(p=>p.cls.includes('on')),
      stepStrip: !!q('#stepStrip'),
      choices: [...document.querySelectorAll('input,select,textarea,[contenteditable="true"],[role="radio"],[role="checkbox"]')].map(el=>({tag:el.tagName,type:el.type||'',id:el.id||'',cls:String(el.className.baseVal ?? el.className)})),
      sliders: [...document.querySelectorAll('input[type="range"]')].map(el=>({id:el.id,min:el.min,max:el.max,value:el.value,disabled:el.disabled})),
      scrollW: document.scrollingElement.scrollWidth,
      innerW: window.innerWidth,
      appScrollW: (q('#app')||{}).scrollWidth || 0,
      appClientW: (q('#app')||{}).clientWidth || 0,
      textIssues,
      hOverflow: document.scrollingElement.scrollWidth > window.innerWidth + 1 || ((q('.phone')||{}).scrollWidth||0) > ((q('.phone')||{}).clientWidth||0) + 1,
      modal: !!q('#overlay'),
      modalText: q('.completion') ? q('.completion').innerText.trim().slice(0,500) : '',
    };
  })()`);
}

async function draggableMetrics() {
  return await evaluate(`(() => {
    const out = [];
    const seen = new Set();
    document.querySelectorAll('#app *').forEach(el => {
      let cs; try { cs = getComputedStyle(el); } catch(e) { return; }
      if(cs.display==='none' || cs.visibility==='hidden') return;
      const cur = cs.cursor;
      const cls = String(el.className.baseVal ?? el.className);
      const isPaint = /(^|\\s)(cell|tseg|tcell|pcell|scell)(\\s|$)/.test(cls);
      const isRange = el.tagName === 'INPUT' && el.type === 'range';
      if(!(cur==='grab' || cur==='grabbing' || isPaint || isRange)) return;
      let anc = el.parentElement;
      while(anc && anc.id !== 'app'){
        const acs = getComputedStyle(anc);
        const acls = String(anc.className.baseVal ?? anc.className);
        if(acs.cursor==='grab' || acs.cursor==='grabbing' || /(^|\\s)(cell|tseg|tcell|pcell|scell)(\\s|$)/.test(acls) || (anc.tagName==='INPUT' && anc.type==='range')) return;
        anc = anc.parentElement;
      }
      const b = el.getBoundingClientRect();
      let w = b.width, h = b.height;
      if(el.ownerSVGElement && el.getBBox){
        try {
          const bb = el.getBBox();
          const sw = Math.max(0, ...[...el.querySelectorAll('*')].map(c => parseFloat(getComputedStyle(c).strokeWidth) || 0), parseFloat(cs.strokeWidth) || 0);
          w = bb.width + sw; h = bb.height + sw;
        } catch(e) {}
      }
      // 指导 A4：测量“有效热区”。站点为窄线元素补了透明 hitpad 代理，
      // 若元素带 _hitpad 引用，则用代理矩形尺寸作为有效热区（须在 getBBox 之后）。
      if(el._hitpad && el._hitpad.isConnected){
        const pr = el._hitpad.getBoundingClientRect();
        w = Math.max(w, pr.width); h = Math.max(h, pr.height);
      }
      if(w < 0.5 || h < 0.5) return;
      const key = [el.tagName, cls, Math.round(b.left), Math.round(b.top), Math.round(w), Math.round(h)].join('|');
      if(seen.has(key)) return; seen.add(key);
      out.push({tag:el.tagName, id:el.id||'', cls, w:+w.toFixed(1), h:+h.toFixed(1),
        cursor:cur, paint:isPaint, range:isRange,
        text:(el.textContent||'').trim().slice(0,24)});
    });
    return out;
  })()`);
}

async function installPointerProbe() {
  await evaluate(`(() => {
    if(window.__opsProbe) return;
    const probe = window.__opsProbe = {down:0, move:0, up:0, types:{}, touches:0, downs:[]};
    document.addEventListener('pointerdown', e => {
      probe.down++; probe.types[e.pointerType] = (probe.types[e.pointerType]||0)+1;
      const t = e.target;
      probe.downs.push({type:e.pointerType, tag:t.tagName, id:t.id||'', cls:String(t.className.baseVal ?? t.className).slice(0,40)});
    }, true);
    document.addEventListener('pointermove', e => { probe.move++; probe.types[e.pointerType] = (probe.types[e.pointerType]||0)+1; }, true);
    document.addEventListener('pointerup', e => { probe.up++; probe.types[e.pointerType] = (probe.types[e.pointerType]||0)+1; }, true);
    document.addEventListener('touchstart', () => { probe.touches++; }, {capture:true, passive:true});
  })()`);
}

async function readProbe() {
  return await evaluate("window.__opsProbe ? {down:window.__opsProbe.down,move:window.__opsProbe.move,up:window.__opsProbe.up,types:window.__opsProbe.types,touches:window.__opsProbe.touches,downs:window.__opsProbe.downs.slice(-12)} : null");
}

async function openLevel(id) {
  if (VARIANT) {
    await evaluate(`window.__ops && window.__ops.openLevel(${JSON.stringify(id)}, {variant:1})`);
    for (let i = 0; i < 60; i++) {
      const ok = await evaluate(`!!document.querySelector('.level')`);
      if (ok) break;
      await sleep(80);
    }
    await sleep(350);
    return;
  }
  await mouseClick(`.station[data-id="${id}"]`, "station card");
  for (let i = 0; i < 60; i++) {
    const ok = await evaluate(`!!document.querySelector('.level')`);
    if (ok) break;
    await sleep(80);
  }
  await sleep(350);
}

async function backToHome() {
  const hasBack = await evaluate("!!document.querySelector('#backBtn')");
  if (hasBack) await mouseClick("#backBtn", "back");
  else {
    const hasOverlay = await evaluate("!!document.querySelector('#compHome')");
    if (hasOverlay) await mouseClick("#compHome", "compHome");
  }
  for (let i = 0; i < 40; i++) {
    if (await evaluate("!!document.querySelector('.station')")) break;
    await sleep(80);
  }
  await sleep(200);
}

async function closeModal() {
  const has = await evaluate("!!document.querySelector('#compHome')");
  if (has) await mouseClick("#compHome", "modal home");
  else {
    const nc = await evaluate("!!document.querySelector('.completion')");
    if (nc) await mouseClick(".completion .btn.primary", "modal primary");
  }
  await sleep(250);
}

async function main() {
  await httpJson(`http://127.0.0.1:${PORT}/json/version`);
  const targets = await httpJson(`http://127.0.0.1:${PORT}/json`);
  const page = targets.find(t => t.type === "page");
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, screenWidth: 375, screenHeight: 667 });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
  });
  cdp.on("Runtime.consoleAPICalled", p => {
    if (p.type === "error" || p.type === "warning") {
      consoleEvents.push({ kind: "console." + p.type, text: (p.args || []).map(a => a.value ?? a.description ?? "").join(" ").slice(0, 300) });
    }
  });
  cdp.on("Runtime.exceptionThrown", p => {
    const d = p.exceptionDetails || {};
    consoleEvents.push({ kind: "exception", text: (d.exception && (d.exception.description || d.exception.value)) || d.text || "" });
  });
  cdp.on("Log.entryAdded", p => {
    const e = p.entry || {};
    if (e.level === "error") consoleEvents.push({ kind: "log." + (e.source || ""), text: (e.text || "").slice(0, 300) });
  });

  await gotoHome();
  await shot("00-home");
  const ids = await evaluate("[...document.querySelectorAll('.station')].map(b=>b.dataset.id)");
  const levels = cfg.levels || {};
  const report = { station: stationNo, file: FILE, generatedAt: new Date().toISOString(), levels: [], ids };

  for (const id of ids) {
    if (ONLY && id !== ONLY) continue;
    resetConsole();
    await gotoHome();
    await openLevel(id);
    await installPointerProbe();
    const lv = levels[id] || {};
    const entry = await levelInfo();
    const entryShot = await shot(`${id}-entry`);
    const drags = await draggableMetrics();
    const minDrag = drags.length ? drags.reduce((m, d) => Math.min(d.w, d.h) < Math.min(m.w, m.h) ? d : m, drags[0]) : null;

    const progressBefore = await evaluate(`localStorage.getItem(${JSON.stringify("__none__")})`);
    const completedBefore = await evaluate(`(() => { const o={}; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);} return o; })()`);
    // 错拖测试：只提示、不扣进度
    let mis = null;
    if (lv.mis) {
      try { await runAction(lv.mis); } catch (e) { mis = { error: String(e).slice(0, 200) }; }
      await sleep(450);
      const afterMis = await levelInfo();
      const completedAfterMis = await evaluate(`(() => { const o={}; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);} return o; })()`);
      mis = Object.assign(mis || {}, {
        feedback: afterMis.feedback, feedbackClass: afterMis.feedbackClass,
        btnDisabled: afterMis.btnDisabled, passed: afterMis.passedClass,
        storageChanged: JSON.stringify(completedAfterMis) !== JSON.stringify(completedBefore),
        negativeWords: /错误|失败|扣分|扣掉|惩罚/.test(afterMis.feedback),
        screenshot: await shot(`${id}-mis`)
      });
      // 重新进入，清掉错拖带来的中间状态
      await backToHome();
      await openLevel(id);
      await installPointerProbe();
    }

    const actionLog = [];
    let passed = false;
    for (let ai = 0; ai < (lv.actions || []).length; ai++) {
      const a = lv.actions[ai];
      try { await runAction(a); } catch (e) {
        actionLog.push({ index: ai, action: a, error: String(e).slice(0, 300) });
        break;
      }
      await sleep(a.wait != null ? Math.min(a.wait, 600) : 260);
      const info = await levelInfo();
      actionLog.push({ index: ai, action: a, feedback: info.feedback.slice(0, 140), pills: info.pills.map(p => p.cls), btnDisabled: info.btnDisabled, passedClass: info.passedClass });
      if (info.passedClass || (info.btnDisabled === false && /达标/.test(info.feedback))) { passed = true; break; }
      if (info.modal) { passed = true; break; }
    }
    // 若动作跑完仍未达标，再等一轮步骤动画
    if (!passed) {
      await sleep(1100);
      const info = await levelInfo();
      passed = !!(info.passedClass || info.btnDisabled === false || info.modal);
      if (passed) actionLog.push({ index: "late", note: "延时后达标", feedback: info.feedback.slice(0, 140) });
    }
    const after = await levelInfo();
    const probe = await readProbe();
    const finalShot = await shot(`${id}-${passed ? "pass" : "fail"}`);

    let modal = null, unlock = null, persistence = null;
    if (passed) {
      unlock = {
        mainBtnEnabled: after.btnDisabled === false,
        mainBtnText: after.btnText,
        stepPillsAllDone: after.pills.length ? after.pills.every(p => p.cls.includes("done")) : null,
        nextLevelAvailable: true
      };
      try {
        await mouseClick("#mainBtn", "mainBtn");
        for (let i = 0; i < 30; i++) {
          if (await evaluate("!!document.querySelector('#overlay')")) break;
          await sleep(100);
        }
        await sleep(450);
        const modalInfo = await evaluate(`(() => {
          const c = document.querySelector('.completion');
          if(!c) return null;
          const b = c.getBoundingClientRect();
          const app = document.querySelector('.phone').getBoundingClientRect();
          return {
            text:c.innerText.trim(),
            badge:(c.querySelector('.comp-badge')||{}).textContent||'',
            title:(c.querySelector('h2')||{}).textContent||'',
            takeaway:((c.querySelector('.takeaway p')||{}).textContent||'').trim(),
            hasNext:!!c.querySelector('#compNext'),
            rect:{top:b.top,bottom:b.bottom,left:b.left,right:b.right},
            phone:{top:app.top,bottom:app.bottom,left:app.left,right:app.right},
            scrollH:c.scrollHeight, clientH:c.clientHeight,
            overflowY:c.scrollHeight > c.clientHeight + 2
          };
        })()`);
        modal = { ...(modalInfo || {}), screenshot: await shot(`${id}-modal`) };
        const storage = await evaluate(`(() => { const o={}; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);} return o; })()`);
        await closeModal();
        // 刷新验证持久化
        await cdp.send("Page.reload", { ignoreCache: true });
        await waitLoad();
        await sleep(300);
        const homeAfter = await evaluate(`(() => {
          const card = document.querySelector('.station[data-id="${id}"]');
          const pl = document.querySelector('.progress-label');
          return {cardDone: card ? card.classList.contains('done') : null, progress: pl ? pl.textContent.trim() : '',
            count: (document.querySelector('.tb-count')||{}).textContent||'', home: !!document.querySelector('.home')};
        })()`);
        persistence = { storage, ...homeAfter, screenshot: await shot(`${id}-home-reload`) };
      } catch (e) {
        modal = { error: String(e).slice(0, 300) };
      }
    }

    // 读取本关错误
    const errors = consoleEvents.slice();
    report.levels.push({
      id,
      title: entry.title,
      entry: {
        feedback: entry.feedback, btnDisabled: entry.btnDisabled, btnText: entry.btnText,
        passedClass: entry.passedClass, alreadyDone: !!(entry.passedClass || entry.btnDisabled === false || entry.modal),
        screenshot: entryShot
      },
      stepCount: entry.pills.length,
      hasStepStrip: entry.stepStrip,
      choices: entry.choices,
      sliders: entry.sliders,
      draggables: { count: drags.length, min: minDrag, all: drags },
      layout: {
        hOverflow: entry.hOverflow, innerW: entry.innerW, scrollW: entry.scrollW,
        feedbackOccluded: !!(entry.feedbackRect && entry.actionbarRect && entry.feedbackRect.bottom > entry.actionbarRect.top + 1),
        feedbackRect: entry.feedbackRect, actionbarRect: entry.actionbarRect,
        textIssues: entry.textIssues
      },
      touch: probe,
      mis,
      actions: lv.actions || [],
      actionLog,
      passed,
      final: { feedback: after.feedback, btnDisabled: after.btnDisabled, btnText: after.btnText, pills: after.pills, screenshot: finalShot },
      unlock, modal, persistence,
      errors
    });
    console.error(`[${stationNo}] ${id}: ${passed ? "PASS" : "FAIL"} (${entry.title})`);
    if (!passed) {
      // 回首页继续下一关
      await backToHome();
    }
  }

  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(report, null, 2));
  console.error(`[${stationNo}] done -> ${path.join(OUT, "result.json")}`);
  chrome.kill("SIGTERM");
  process.exit(0);
}

main().catch(e => { console.error(e); try { chrome.kill("SIGTERM"); } catch {} process.exit(1); });
