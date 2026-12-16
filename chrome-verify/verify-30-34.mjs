import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, OUT_ROOT, requireChrome } from "./_env.mjs";

const OUT = path.join(OUT_ROOT, "verify-30-34");
const PORT = 9555;
const PROFILE = path.join(OUT_ROOT, "profile-30-34");
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const ALL = fs.readdirSync(ROOT)
  .filter(f => /^数学发明家-第\d{2}站-.*\.html$/.test(f))
  .filter(f => /第(3[0-4])站/.test(f))
  .sort((a, b) => a.localeCompare(b, "zh"));
const only = process.argv[2] || null;
const FILES = only ? ALL.filter(f => f.includes(`第${only}站`)) : ALL;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(requireChrome(), [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--no-first-run", "--no-default-browser-check",
  "--disable-gpu", "--disable-dev-shm-usage",
  "--allow-file-access-from-files",
  "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", d => { if (process.env.CHROME_LOG) process.stderr.write(d); });

async function httpJson(url, method = "GET") {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(url, { method }); return await r.json(); } catch { await sleep(200); }
  }
  throw new Error("Chrome CDP not reachable");
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
      this.ws.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.id && this.pending.has(m.id)) {
          const { resolve, reject } = this.pending.get(m.id);
          this.pending.delete(m.id);
          m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
        } else if (m.method) this.events.push(m);
      };
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("Timeout " + method)); } }, 20000);
    });
  }
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
  if (res.exceptionDetails) throw new Error("Eval error: " + JSON.stringify(res.exceptionDetails).slice(0, 500));
  return res.result.value;
}

async function waitLoad(cdp) {
  for (let i = 0; i < 80; i++) {
    try { if (await evaluate(cdp, "document.readyState") === "complete") break; } catch {}
    await sleep(80);
  }
  await sleep(350);
}

async function waitFor(cdp, expr, timeout = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await evaluate(cdp, expr)) return true; } catch {}
    await sleep(60);
  }
  return false;
}

async function clickPoint(cdp, x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function rectOf(cdp, selector) {
  return await evaluate(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({block:'center', inline:'center'});
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return {x:r.left+r.width/2, y:r.top+r.height/2, w:r.width, h:r.height,
      text:(el.innerText||el.textContent||'').trim().slice(0,50), disabled:!!el.disabled,
      cls:String(el.className.baseVal ?? el.className)};
  })()`);
}

async function clickSelector(cdp, selector, wait = 90) {
  const r = await rectOf(cdp, selector);
  if (!r) throw new Error("not found/visible: " + selector);
  await clickPoint(cdp, r.x, r.y);
  if (wait) await sleep(wait);
  return r;
}

async function shot(cdp, name) {
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  const p = path.join(OUT, name);
  fs.writeFileSync(p, Buffer.from(r.data, "base64"));
  return p;
}

async function screenInfo(cdp) {
  return await evaluate(cdp, `(() => {
    const q = s => document.querySelector(s);
    const main = q('#mainBtn');
    const dots = [...document.querySelectorAll('.rounds i')].map(i => i.className);
    return {
      home: !!q('.home'),
      level: !!main,
      levelTitle: (q('.tb-title b')?.textContent || '').trim(),
      missionTitle: (q('.mission h2')?.textContent || '').trim(),
      dots,
      round: window.__mathStation?.state?.round,
      main: main ? { disabled: !!main.disabled, label: (main.textContent || '').trim() } : null,
      feedback: q('#feedback') ? { text:(q('#feedback').innerText || '').trim(), cls:q('#feedback').className } : null,
      overlay: !!q('#overlay.show') || !!q('.completion'),
      completion: q('.completion') ? {
        kicker: (q('.comp-kicker')?.textContent || '').trim(),
        title: (q('.completion h2')?.textContent || '').trim(),
        body: (q('.comp-body')?.textContent || '').trim(),
        take: (q('.takeaway p')?.textContent || '').trim(),
        next: (q('#compNext')?.textContent || '').trim(),
        hasHome: !!q('#compHome')
      } : null,
      progressLabel: (q('.progress-label')?.textContent || '').trim(),
      doneCards: document.querySelectorAll('.station.done').length,
      stageLen: ((q('#stageInner') || q('.stage'))?.innerHTML || '').length,
      levels: document.querySelectorAll('.station').length,
      stageInnerLen: (q('#stageInner')?.innerHTML || '').length,
      why: {
        block: !!q('#stageInner .why-block') || !!q('.why-block'),
        text: (q('#feedback')?.innerText || '').includes('这说明什么'),
        again: [...document.querySelectorAll('button, a')].some(b => /换个数字再来一次|再玩一次/.test(b.textContent || ''))
      },
      modalWhy: {
        block: !!q('.completion .modal-why') || !!q('.completion .why-block'),
        text: (q('.completion')?.innerText || '').includes('这说明什么'),
        again: [...document.querySelectorAll('.completion button')].some(b => /换个数字再来一次|再玩一次/.test(b.textContent || ''))
      }
    };
  })()`);
}

async function visibilityInfo(cdp) {
  return await evaluate(cdp, `(() => {
    const clip = (el, r) => {
      let l = r.left, t = r.top, rr = r.right, b = r.bottom;
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const pr = p.getBoundingClientRect();
          l = Math.max(l, pr.left); t = Math.max(t, pr.top);
          rr = Math.min(rr, pr.right); b = Math.min(b, pr.bottom);
        }
      }
      const w = rr - l, h = b - t;
      if (w <= 2 || h <= 2) return null;
      return {width:w, height:h};
    };
    const fb = document.querySelector('#feedback');
    let fbRatio = null, fbRect = null;
    if (fb) {
      const range = document.createRange();
      range.selectNodeContents(fb);
      const rr = range.getBoundingClientRect();
      fbRect = {top:Math.round(rr.top), bottom:Math.round(rr.bottom), height:Math.round(rr.height)};
      const c = clip(fb, rr);
      fbRatio = c ? Math.min(1, c.height / Math.max(1, rr.height)) : 0;
    }
    const sc = document.querySelector('.level-scroll');
    return { fbRatio: fbRatio === null ? null : +fbRatio.toFixed(2), fbRect,
      scrollTop: sc ? Math.round(sc.scrollTop) : null, scrollHeight: sc ? sc.scrollHeight : null, clientHeight: sc ? sc.clientHeight : null };
  })()`);
}

async function measure(cdp) {
  return await evaluate(cdp, `(() => {
    const vw = document.documentElement.clientWidth;
    const de = document.documentElement, b = document.body;
    const clippedAncestor = el => {
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (['hidden','clip','auto','scroll'].includes(cs.overflowX)) return true;
      }
      return false;
    };
    const visibleOffenders = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (r.right > vw + 1 || r.left < -1) {
        if (!clippedAncestor(el)) visibleOffenders.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className.baseVal ?? el.className).slice(0,40),
          left: Math.round(r.left*10)/10, right: Math.round(r.right*10)/10, w: Math.round(r.width*10)/10
        });
      }
    }
    const hScrollers = [];
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (['auto','scroll'].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 1) {
        hScrollers.push({tag:el.tagName.toLowerCase(), cls:String(el.className.baseVal ?? el.className).slice(0,40), sw:el.scrollWidth, cw:el.clientWidth});
      }
    }
    return {
      viewportWidth: vw, docScrollWidth: de.scrollWidth, bodyScrollWidth: b.scrollWidth,
      docOverflow: de.scrollWidth > vw + 1,
      maxRight: Math.max(0, ...visibleOffenders.map(o => o.right - vw)),
      visibleOffenders: visibleOffenders.slice(0,12),
      hScrollers: hScrollers.slice(0,12)
    };
  })()`);
}

async function textIssues(cdp) {
  return await evaluate(cdp, `(() => {
    const VW = innerWidth, VH = innerHeight;
    const overlay = document.querySelector('#overlay');
    const root = overlay || document.body;
    const visible = el => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < VH && r.right > 0 && r.left < VW;
    };
    const hasDirectText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
    const clipped = [];
    for (const el of root.querySelectorAll('*')) {
      if (!visible(el) || !hasDirectText(el)) continue;
      const cs = getComputedStyle(el);
      const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
      const hides = cs.overflowX === 'hidden' || cs.overflowY === 'hidden' || cs.overflow === 'hidden' || clamp || cs.textOverflow === 'ellipsis';
      if (hides && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
        clipped.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className.baseVal ?? el.className).slice(0,50),
          text: el.textContent.trim().slice(0,50),
          sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight,
          ellipsis: cs.textOverflow === 'ellipsis'
        });
      }
    }
    const leaves = [];
    const clipRect = (el, r) => {
      let l = r.left, t = r.top, rr = r.right, b = r.bottom;
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const pr = p.getBoundingClientRect();
          l = Math.max(l, pr.left); t = Math.max(t, pr.top);
          rr = Math.min(rr, pr.right); b = Math.min(b, pr.bottom);
        }
      }
      const w = rr - l, h = b - t;
      if (w <= 2 || h <= 2) return null;
      return { left:l, top:t, right:rr, bottom:b, width:w, height:h };
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let tn;
    while ((tn = walker.nextNode())) {
      const txt = tn.textContent.trim();
      if (!txt) continue;
      const parent = tn.parentElement;
      if (!parent) continue;
      const cs0 = getComputedStyle(parent);
      if (cs0.visibility === 'hidden' || cs0.display === 'none') continue;
      if (parent.closest('.confetti')) continue;
      const range = document.createRange();
      range.selectNodeContents(tn);
      for (const raw of range.getClientRects()) {
        if (raw.width < 8 || raw.height < 8) continue;
        const r = clipRect(parent, raw);
        if (!r) continue;
        leaves.push({ el: parent, r, text: txt.slice(0,30), cls: String(parent.className.baseVal ?? parent.className).slice(0,40) });
      }
    }
    const overlaps = [];
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        const A = leaves[i], B = leaves[j];
        if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
        const x = Math.min(A.r.right, B.r.right) - Math.max(A.r.left, B.r.left);
        const y = Math.min(A.r.bottom, B.r.bottom) - Math.max(A.r.top, B.r.top);
        if (x > 4 && y > 4) {
          const inter = x * y;
          const minA = Math.min(A.r.width * A.r.height, B.r.width * B.r.height);
          if (inter / minA > 0.25) {
            overlaps.push({a:A.text, acls:A.cls, b:B.text, bcls:B.cls, ratio:+(inter/minA).toFixed(2)});
          }
        }
      }
    }
    return { clipped: clipped.slice(0,20), overlaps: overlaps.slice(0,10) };
  })()`);
}

function collectErrors(cdp) {
  const errs = [];
  for (const e of cdp.events) {
    if (e.method === "Runtime.exceptionThrown") {
      const d = e.params.exceptionDetails;
      errs.push({ type: "exception", text: (d.exception && d.exception.description) || d.text });
    } else if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) {
      errs.push({ type: "console." + e.params.type, text: e.params.args.map(a => a.value ?? a.description ?? a.type).join(" ").slice(0, 400) });
    } else if (e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level)) {
      errs.push({ type: "log." + e.params.entry.level, text: e.params.entry.text, url: e.params.entry.url });
    }
  }
  return errs;
}

async function newPage(url) {
  const t = await httpJson(`http://127.0.0.1:${PORT}/json/new?about:blank`, "PUT");
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  try { await cdp.send("Animation.enable"); await cdp.send("Animation.setPlaybackRate", { playbackRate: 10 }); } catch {}
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Page.navigate", { url });
  await waitLoad(cdp);
  return { cdp, targetId: t.id };
}

async function closePage(cdp, targetId) {
  try { await cdp.send("Target.closeTarget", { targetId }); } catch {}
  try { cdp.ws.close(); } catch {}
}

/* ---------- 解题：滑杆 + 分段按钮 ---------- */
async function isSolved(cdp) {
  return await evaluate(cdp, `(() => { const b=document.querySelector('#mainBtn'); return !!b && !b.disabled; })()`);
}

async function clickSeg(cdp, index) {
  const r = await evaluate(cdp, `(() => {
    const els = [...document.querySelectorAll('#stageInner .seg')];
    const el = els[${index}];
    if (!el) return null;
    el.scrollIntoView({block:'center', inline:'center'});
    const b = el.getBoundingClientRect();
    return {x:b.left+b.width/2, y:b.top+b.height/2, text:(el.innerText||el.textContent||'').trim().slice(0,20)};
  })()`);
  if (!r) return null;
  await clickPoint(cdp, r.x, r.y);
  await sleep(70);
  return r;
}

async function bruteRanges(cdp) {
  return await evaluate(cdp, `(() => {
    const inputs = [...document.querySelectorAll('#stageInner input[type="range"]')];
    if (!inputs.length) return false;
    const solved = () => { const b = document.querySelector('#mainBtn'); return !!b && !b.disabled; };
    const fire = el => el.dispatchEvent(new Event('input', { bubbles: true }));
    const vals = inputs.map(r => {
      const min = +r.min, max = +r.max, step = +r.step || 0.01;
      const n = Math.round((max - min) / step);
      const arr = [];
      for (let i = 0; i <= n; i++) arr.push(+(min + i * step).toFixed(6));
      return arr;
    });
    if (inputs.length === 1) {
      for (const v of vals[0]) {
        inputs[0].value = v; fire(inputs[0]);
        if (solved()) return true;
      }
      return false;
    }
    if (inputs.length === 2) {
      for (const a of vals[0]) {
        inputs[0].value = a; fire(inputs[0]);
        for (const b of vals[1]) {
          inputs[1].value = b; fire(inputs[1]);
          if (solved()) return true;
        }
      }
      return false;
    }
    // 3+ 滑杆：轮转采样，避免组合爆炸
    for (let i = 0; i < 6000; i++) {
      inputs.forEach((el, k) => {
        const arr = vals[k];
        el.value = arr[(i * (k + 1) * 7 + k) % arr.length];
        fire(el);
      });
      if (solved()) return true;
    }
    return false;
  })()`);
}

function sequencesFor(n) {
  const seqs = [[]];
  for (let i = 0; i < n; i++) seqs.push([i]);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) seqs.push([i, j]);
  if (n > 2) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) if (i !== j && j !== k && i !== k) seqs.push([i, j, k]);
  return seqs;
}

async function solveScreen(cdp) {
  const rec = { attempts: [], solved: false, error: null, seq: null };
  try {
    if (await isSolved(cdp)) { rec.solved = true; return rec; }
    const ctrls = await evaluate(cdp, `(() => ({
      segs: [...document.querySelectorAll('#stageInner .seg')].length,
      ranges: document.querySelectorAll('#stageInner input[type="range"]').length
    }))()`);
    const seqs = sequencesFor(ctrls.segs);
    for (const seq of seqs) {
      for (const idx of seq) {
        const r = await clickSeg(cdp, idx);
        if (r) rec.attempts.push({ seg: idx, text: r.text });
        if (await isSolved(cdp)) { rec.solved = true; rec.seq = seq; return rec; }
      }
      if (await bruteRanges(cdp)) { rec.solved = true; rec.seq = seq; return rec; }
    }
    rec.error = `controls=${JSON.stringify(ctrls)}；已尝试 ${rec.attempts.length} 次点击与全部滑杆组合`;
  } catch (e) { rec.error = e.message; }
  return rec;
}

function addIssue(list, stationNo, level, round, type, desc, evidence) {
  list.push({ station: stationNo, level, round, type, desc, evidence });
}

/* ---------- 单站验收 ---------- */
async function verifyStation(file, no) {
  const url = "file://" + encodeURI(path.join(ROOT, file));
  const { cdp, targetId } = await newPage(url);
  await evaluate(cdp, `localStorage.clear()`);
  await cdp.send("Page.reload");
  await waitLoad(cdp);
  cdp.events.length = 0;
  const t0 = Date.now();
  const result = {
    no, file, title: "", pass: true,
    levels: 0, rounds: 0, screens: 0,
    mainLockedAtEntry: 0, mainLockedViolations: [],
    noAdvanceTests: 0, noAdvanceViolations: [],
    correctFeedbackOk: 0, correctFeedbackFail: [],
    completionModals: 0, completionFail: [],
    refresh: null,
    overflowChecks: 0, overflowMaxPx: 0, overflowIssues: [],
    textClipped: [], textOverlaps: [], textCheckScreens: 0,
    consoleErrors: [], consoleWarnings: [],
    screenshots: [], issues: [], roundsDetail: [], feedbackVisibility: [], answerLayout: [],
    whyFeature: { rounds: 0, roundPresent: 0, modalPresent: 0, detail: [] },
    error: null
  };
  const shots = async name => { const p = await shot(cdp, name); result.screenshots.push(path.basename(p)); return p; };
  const issueShot = async name => { const p = await shots(name); return "chrome-verify/verify-30-34/" + path.basename(p); };
  const seenText = new Set();
  const reached = new Set();
  const collectScreen = async (label, capture) => {
    const m = await measure(cdp);
    result.overflowChecks++;
    result.overflowMaxPx = Math.max(result.overflowMaxPx, m.maxRight);
    if (m.docOverflow || m.visibleOffenders.length) {
      const key = "overflow|" + label;
      if (!reached.has(key)) {
        reached.add(key);
        const shotPath = await issueShot(`${no}-overflow-${label}.png`);
        const [lv, rd] = parseLabel(label);
        addIssue(result.issues, no, lv, rd, "横向溢出", `页面横向溢出 ${m.docOverflow ? "docScrollWidth=" + m.docScrollWidth : "元素越界"}；最大越界 ${m.maxRight}px；越界元素 ${m.visibleOffenders.length} 个（${label}）`, shotPath);
        result.overflowIssues.push({ label, ...m, shot: shotPath });
      }
    }
    const ti = await textIssues(cdp);
    result.textCheckScreens++;
    for (const c of ti.clipped) {
      const k = "clip|" + c.tag + "|" + c.cls + "|" + c.text;
      if (seenText.has(k)) continue;
      seenText.add(k);
      result.textClipped.push({ ...c, label });
      const shotPath = await issueShot(`${no}-clip-${label}.png`);
      const [lv, rd] = parseLabel(label);
      addIssue(result.issues, no, lv, rd, "文字截断", `${c.tag}.${c.cls} 文字「${c.text}」scroll ${c.sw}x${c.sh} > client ${c.cw}x${c.ch}（${label}）`, shotPath);
    }
    for (const o of ti.overlaps) {
      const k = "ov|" + o.acls + "|" + o.a + "|" + o.bcls + "|" + o.b;
      if (seenText.has(k)) continue;
      seenText.add(k);
      result.textOverlaps.push({ ...o, label });
      const shotPath = await issueShot(`${no}-overlap-${label}.png`);
      const [lv, rd] = parseLabel(label);
      addIssue(result.issues, no, lv, rd, "文字重叠", `「${o.a}」与「${o.b}」重叠 ${Math.round(o.ratio * 100)}%（${label}）`, shotPath);
    }
    if (capture) await shots(capture);
  };
  const parseLabel = label => {
    const m1 = /^L(\d+)R(\d+)/.exec(label);
    if (m1) return [Number(m1[1]), Number(m1[2])];
    const m2 = /^L(\d+)/.exec(label);
    if (m2) return [Number(m2[1]), 0];
    return [0, 0];
  };

  try {
    const home = await screenInfo(cdp);
    result.title = (await evaluate(cdp, `document.title`)) || "";
    result.levels = home.levels;
    await shots(`${no}-home.png`);
    await collectScreen("home", null);
    if (home.levels !== 5) {
      addIssue(result.issues, no, 0, 0, "关卡数量异常", `首页关卡卡片 ${home.levels} 个，预期 5 个`, null);
    }

    const firstId = await evaluate(cdp, `document.querySelector('.station')?.dataset.id`);
    if (!firstId) throw new Error("首页没有关卡卡片");
    await clickSelector(cdp, `.station[data-id="${firstId}"]`, 350);

    for (let li = 0; li < 5; li++) {
      const levelEntry = await screenInfo(cdp);
      if (!levelEntry.level) throw new Error(`第 ${li + 1} 关未打开`);
      await collectScreen(`L${li + 1}-entry`, `L${li + 1}-entry-${no}.png`);
      if (levelEntry.dots.length !== 3) {
        addIssue(result.issues, no, li + 1, 0, "轮次数量异常", `轮次圆点为 ${levelEntry.dots.length} 个，预期 3 个`, null);
      }

      let lastRound = -1;
      for (let step = 0; step < 12; step++) {
        const s = await screenInfo(cdp);
        if (s.overlay) break;
        if (!s.level) break;
        const round = typeof s.round === "number" ? s.round : 0;
        if (round !== lastRound) {
          lastRound = round;
          result.roundsDetail.push({ level: li + 1, round: round + 1, title: s.missionTitle, mainDisabledAtEntry: !!s.main?.disabled });
          if (s.main?.disabled) result.mainLockedAtEntry++;
          else {
            result.mainLockedViolations.push({ level: li + 1, round: round + 1, label: s.main?.label });
            addIssue(result.issues, no, li + 1, round + 1, "主按钮未锁定", `进入本轮时主按钮可点击：${s.main?.label}`, await issueShot(`${no}-unlocked-L${li + 1}R${round + 1}.png`));
          }
          if (s.main?.disabled) {
            result.noAdvanceTests++;
            const before = [s.missionTitle, s.stageInnerLen, s.main?.label, s.feedback?.text].join("|");
            try { await clickSelector(cdp, "#mainBtn", 120); } catch {}
            const s2 = await screenInfo(cdp);
            const after = [s2.missionTitle, s2.stageInnerLen, s2.main?.label, s2.feedback?.text].join("|");
            if (before !== after) {
              result.noAdvanceViolations.push({ level: li + 1, round: round + 1 });
              addIssue(result.issues, no, li + 1, round + 1, "未作答可前进", "主按钮锁定状态下点击后界面仍前进", await issueShot(`${no}-advanced-L${li + 1}R${round + 1}.png`));
            }
          }
        }
        const solve = await solveScreen(cdp);
        if (!solve.solved) {
          addIssue(result.issues, no, li + 1, round + 1, "无法完成本轮", solve.error || "未解锁继续按钮", await issueShot(`${no}-stuck-L${li + 1}R${round + 1}.png`));
          throw new Error(`第 ${li + 1} 关第 ${round + 1} 轮无法完成：${solve.error || "未解锁"}`);
        }
        result.rounds++;
        await sleep(420); // 等 api.solve 的平滑滚动结束
        const solved = await screenInfo(cdp);
        const vis = await visibilityInfo(cdp);
        result.feedbackVisibility.push({ level: li + 1, round: round + 1, ...vis });
        if (vis.fbRatio !== null && vis.fbRatio < 0.9) {
          addIssue(result.issues, no, li + 1, round + 1, "答对反馈不在可视区", `反馈仅 ${Math.round(vis.fbRatio * 100)}% 在可视区（rect ${JSON.stringify(vis.fbRect)}，scrollTop ${vis.scrollTop}/${vis.scrollHeight}，视口 ${vis.clientHeight}）`, await issueShot(`${no}-fbhidden-L${li + 1}R${round + 1}.png`));
        }
        /* 答对后布局断言：内部残余滚动 0、说明面板不遮挡滑杆、面板不压住反馈条 */
        const lay = await evaluate(cdp, `(() => {
          const sc = document.querySelector('.level-scroll');
          const w = document.querySelector('.why-block');
          const r = document.querySelector('#stageInner input[type=range]') || document.querySelector('.stage input[type=range]');
          const wb = w ? w.getBoundingClientRect() : null;
          const rb = r ? r.getBoundingClientRect() : null;
          const fb = document.querySelector('#feedback');
          const fbb = fb ? fb.getBoundingClientRect() : null;
          const cover = (a, b) => (a && b) ? Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) : 0;
          return {
            residual: sc ? Math.max(0, sc.scrollHeight - sc.clientHeight) : 0,
            scrollTop: sc ? Math.round(sc.scrollTop) : 0,
            whyCoverRange: Math.round(cover(rb, wb)),
            whyCoverFeedback: Math.round(cover(fbb, wb)),
            rangeHeight: rb ? Math.round(rb.height) : 0,
            whyH: wb ? Math.round(wb.height) : 0,
            dockH: document.querySelector('.feedback-dock') ? Math.round(document.querySelector('.feedback-dock').getBoundingClientRect().height) : 0,
            padBottom: sc ? getComputedStyle(sc).paddingBottom : '',
            whyBottom: wb ? Math.round(wb.bottom) : 0,
            fbBottom: fbb ? Math.round(fbb.bottom) : 0,
            fbTop: fbb ? Math.round(fbb.top) : 0
          };
        })()`);
        result.answerLayout.push({ level: li + 1, round: round + 1, ...lay });
        if (lay.residual > 1) {
          addIssue(result.issues, no, li + 1, round + 1, "答对后仍有内部滚动", `残余 ${lay.residual}px（scrollTop ${lay.scrollTop}）`, await issueShot(`${no}-residual-L${li + 1}R${round + 1}.png`));
        }
        if (lay.whyCoverRange > 4) {
          addIssue(result.issues, no, li + 1, round + 1, "说明面板遮挡滑杆", `重叠 ${lay.whyCoverRange}px / 滑杆高 ${lay.rangeHeight}px`, await issueShot(`${no}-coverslider-L${li + 1}R${round + 1}.png`));
        }
        if (lay.whyCoverFeedback > 4) {
          addIssue(result.issues, no, li + 1, round + 1, "说明面板遮挡反馈条", `重叠 ${lay.whyCoverFeedback}px`, await issueShot(`${no}-coverfb-L${li + 1}R${round + 1}.png`));
        }
        const fbText = solved.feedback?.text || "";
        if (/明白了|对了|答对|正确/.test(fbText) && /good/.test(solved.feedback?.cls || "")) result.correctFeedbackOk++;
        else {
          result.correctFeedbackFail.push({ level: li + 1, round: round + 1, fb: fbText, cls: solved.feedback?.cls });
          addIssue(result.issues, no, li + 1, round + 1, "答对反馈异常", `反馈文字/样式不匹配：${fbText} / ${solved.feedback?.cls}`, await issueShot(`${no}-fbfail-L${li + 1}R${round + 1}.png`));
        }
        result.whyFeature.rounds++;
        if (solved.why.block || solved.why.text) result.whyFeature.roundPresent++;
        result.whyFeature.detail.push({ level: li + 1, round: round + 1, why: solved.why });
        await collectScreen(`L${li + 1}R${round + 1}-solved`, null);
        await clickSelector(cdp, "#mainBtn", 260);
      }

      const afterLevel = await screenInfo(cdp);
      if (!afterLevel.overlay) {
        addIssue(result.issues, no, li + 1, lastRound + 1, "完成弹层缺失", "完成 3 轮后没有出现完成弹层", await issueShot(`${no}-nomodal-L${li + 1}.png`));
        break;
      }
      result.completionModals++;
      const c = afterLevel.completion || {};
      const modalOk = !!(c.kicker && c.title && c.body && c.take && c.next);
      if (!modalOk) {
        addIssue(result.issues, no, li + 1, 3, "完成弹层内容缺失", JSON.stringify(c).slice(0, 300), await issueShot(`${no}-modalbare-L${li + 1}.png`));
      }
      if (afterLevel.modalWhy.block || afterLevel.modalWhy.text) result.whyFeature.modalPresent++;
      await sleep(1200);
      const modalDom = await evaluate(cdp, `(() => {
        const c = document.querySelector('.completion');
        if (!c) return null;
        return { html: c.innerHTML.slice(0, 1200), children: [...c.children].map(e => e.tagName + '.' + (e.className||'')).slice(0,20) };
      })()`);
      await shots(`${no}-L${li + 1}-modal.png`);
      await collectScreen(`L${li + 1}-modal`, null);
      result.completionFail.push({ level: li + 1, ok: modalOk, kicker: c.kicker, next: c.next, why: afterLevel.modalWhy, dom: modalDom });
      // 命名时刻：弹层先让学生起名，说明区在命名后才展开
      const nm = await evaluate(cdp, `(() => {
        const locked = document.querySelector('#compLocked');
        const opts = [...document.querySelectorAll('.nm-opt')].filter(b => b.offsetParent !== null).length;
        return { opts, locked: locked ? !locked.hidden : null };
      })()`);
      if (nm.opts > 0) {
        await clickSelector(cdp, ".nm-opt", 300);
        await sleep(320);
      }
      const named = await evaluate(cdp, `(() => {
        const locked = document.querySelector('#compLocked');
        const term = document.querySelector('.nm-term b');
        return { locked: locked ? !locked.hidden : null, term: term ? term.textContent.trim() : "" };
      })()`);
      if (nm.opts > 0 && (!named.locked || !named.term)) {
        addIssue(result.issues, no, li + 1, 3, "命名后未展开术语", `选项 ${nm.opts} 个；说明区 ${named.locked}；术语「${named.term}」`, await issueShot(`${no}-naming-L${li + 1}.png`));
      }
      result.naming = result.naming || [];
      result.naming.push({ level: li + 1, opts: nm.opts, locked: named.locked, term: named.term });
      await shots(`${no}-L${li + 1}-named.png`);
      await clickSelector(cdp, "#compNext", 350);
    }

    // 全部完成后应回到首页
    await waitFor(cdp, `!!document.querySelector('.home')`, 2500);
    const doneHome = await screenInfo(cdp);
    if (!doneHome.home) {
      addIssue(result.issues, no, 5, 3, "未返回首页", "完成第 5 关后没有回到首页", await issueShot(`${no}-nohome.png`));
    }
    await shots(`${no}-home-done.png`);
    await collectScreen("home-done", null);
    result.progressAfterDone = { label: doneHome.progressLabel, doneCards: doneHome.doneCards };
    if (doneHome.doneCards !== 5) {
      addIssue(result.issues, no, 0, 0, "完成标记异常", `完成首页 done 卡片 ${doneHome.doneCards} 个，预期 5 个`, null);
    }

    // 刷新后进度
    await cdp.send("Page.reload");
    await waitLoad(cdp);
    const reloadHome = await screenInfo(cdp);
    await shots(`${no}-home-reload.png`);
    result.refresh = {
      label: reloadHome.progressLabel, doneCards: reloadHome.doneCards,
      ok: doneHome.progressLabel === reloadHome.progressLabel && reloadHome.doneCards === 5
    };
    if (!result.refresh.ok) {
      addIssue(result.issues, no, 5, 3, "刷新后进度丢失", `完成时 ${doneHome.progressLabel} / ${doneHome.doneCards} 关；刷新后 ${reloadHome.progressLabel} / ${reloadHome.doneCards} 关`, await issueShot(`${no}-refresh-fail.png`));
    }

    // 指定功能：这说明什么 / 换个数字再来一次
    if (result.whyFeature.roundPresent === 0) {
      addIssue(result.issues, no, 0, 0, "缺少「这说明什么」", `5 关 × 3 轮的答对界面均未出现「这说明什么」区块（0/${result.whyFeature.rounds}）`, null);
    }
    if (result.whyFeature.modalPresent === 0) {
      addIssue(result.issues, no, 0, 0, "完成弹层缺少「这说明什么」", "5 个完成弹层均未出现「这说明什么」，也没有「换个数字再来一次」按钮", "chrome-verify/verify-30-34/" + `${no}-L1-modal.png`);
    }

    const errs = collectErrors(cdp);
    result.consoleErrors = errs.filter(e => e.type === "exception" || e.type === "console.error" || e.type === "log.error");
    result.consoleWarnings = errs.filter(e => e.type === "console.warning" || e.type === "log.warning");
    if (result.consoleErrors.length) addIssue(result.issues, no, 0, 0, "console 报错/异常", JSON.stringify(result.consoleErrors).slice(0, 500), null);

  } catch (e) {
    result.error = e.message;
    result.issues.push({ station: no, level: 0, round: 0, type: "验收中断", desc: e.message, evidence: null });
  } finally {
    result.pass = result.issues.length === 0;
    result.durationMs = Date.now() - t0;
    fs.writeFileSync(path.join(OUT, `station-${no}.json`), JSON.stringify(result, null, 2));
    await closePage(cdp, targetId);
  }
  return result;
}

const results = [];
try {
  for (const file of FILES) {
    const m = file.match(/第(\d{2})站/);
    const no = m ? m[1] : "??";
    process.stdout.write(`\n===== 第${no}站 ${file} =====\n`);
    const r = await verifyStation(file, no);
    results.push(r);
    console.log(`${r.pass ? "PASS" : "FAIL"} | 关卡 ${r.levels} | 作答 ${r.rounds} | 弹层 ${r.completionModals} | 溢出 ${r.overflowMaxPx}px | console ${r.consoleErrors.length} | 截断 ${r.textClipped.length} | 重叠 ${r.textOverlaps.length} | 说明 ${r.whyFeature.roundPresent}/${r.whyFeature.rounds} | 弹层说明 ${r.whyFeature.modalPresent} | ${Math.round(r.durationMs / 1000)}s`);
    if (r.error) console.log("  ERROR:", r.error);
    for (const i of r.issues) console.log(`  - [${i.type}] L${i.level}R${i.round} ${i.desc}`);
  }
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(results, null, 2));
  const failed = results.filter(r => !r.pass);
  console.log("\nDONE " + results.length + " station(s), FAIL " + failed.length);
  if (failed.length) {
    const nameOf = r => "第" + ((r.file || "").match(/第(\d{2})站/) || [, "??"])[1] + "站";
    console.log("FAILED: " + failed.map(nameOf).join("、"));
    process.exitCode = 1;
  }
} catch (e) {
  console.error("FATAL", e);
  fs.writeFileSync(path.join(OUT, "summary-fatal.json"), JSON.stringify(results, null, 2));
  process.exitCode = 1;
} finally {
  await sleep(300);
  chrome.kill("SIGKILL");
}
