import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/verify-stations");
const PORT = 9555;
const PROFILE = path.join(ROOT, "chrome-verify/verify-stations-profile");
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const only = process.argv[2] || null;

const ALL = fs.readdirSync(ROOT)
  .filter(f => /^数学发明家-第\d{2}站-.*\.html$/.test(f))
  .sort((a, b) => a.localeCompare(b, "zh"));
const FILES = only ? ALL.filter(f => f.includes(`第${only}站`)) : ALL;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, [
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

async function rectOf(cdp, selector, label = "") {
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

async function clickSelector(cdp, selector, label = "", wait = 90) {
  const r = await rectOf(cdp, selector, label);
  if (!r) throw new Error(`[${label}] not found/visible: ${selector}`);
  await clickPoint(cdp, r.x, r.y);
  if (wait) await sleep(wait);
  return r;
}

async function clickFirstEnabled(cdp, selector, label = "", wait = 90) {
  const r = await evaluate(cdp, `(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => !e.disabled);
    if (!el) return null;
    el.scrollIntoView({block:'center', inline:'center'});
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) return null;
    return {x:b.left+b.width/2, y:b.top+b.height/2, text:(el.innerText||el.textContent||'').trim().slice(0,50)};
  })()`);
  if (!r) return null;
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
    const pick = s => (q(s)?.textContent || '').trim();
    const dots = [...document.querySelectorAll('.rounds i')].map(i => i.className);
    const rows = {};
    for (const b of document.querySelectorAll('[data-row]')) {
      const k = b.dataset.row;
      (rows[k] ||= []).push({ text:(b.innerText||b.textContent||'').trim().slice(0,30), disabled:!!b.disabled, cls:String(b.className.baseVal ?? b.className) });
    }
    return {
      home: !!q('.home'),
      level: !!main,
      levelNo: (q('.tb-title span')?.textContent || '').match(/第\\s*(\\d+)/)?.[1] || '',
      levelTitle: (q('.tb-title b')?.textContent || '').trim(),
      missionTitle: (q('.mission h2')?.textContent || '').trim(),
      dots,
      round: window.__mathStation?.state?.round,
      stage: window.__mathStation?.state?.stage,
      main: main ? { disabled: !!main.disabled, label: (main.textContent || '').trim() } : null,
      choiceEnabled: [...document.querySelectorAll('[data-opt]')].filter(b => !b.disabled).length,
      choiceTotal: document.querySelectorAll('[data-opt]').length,
      rowCount: Object.keys(rows).length,
      rowEnabled: Object.values(rows).reduce((n, a) => n + a.filter(b => !b.disabled).length, 0),
      clickEnabled: [...document.querySelectorAll('[data-click]')].filter(b => !b.classList.contains('hit-wrong')).length,
      clickTotal: document.querySelectorAll('[data-click]').length,
      numpad: !!q('[data-key="ok"]'),
      feedback: q('#feedback') ? { text:(q('#feedback').innerText || '').trim(), cls:q('#feedback').className } : null,
      pickRight: document.querySelectorAll('.pick-right').length,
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
      stageLen: ((q('#stage') || q('.stage'))?.innerHTML || '').length,
      levels: document.querySelectorAll('.station').length,
    };
  })()`);
}

function sig(s) {
  return [s.missionTitle, s.dots.join(","), s.stageLen, s.main?.label, s.choiceTotal, s.choiceEnabled, s.rowCount, s.rowEnabled, s.clickTotal, s.clickEnabled].join("|");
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
    const pr = document.querySelector('.pick-right');
    let pickVisible = null;
    if (pr) {
      const rr = pr.getBoundingClientRect();
      const c = clip(pr, rr);
      pickVisible = !!(c && c.width > 4 && c.height > 4);
    }
    const sc = document.querySelector('.level-scroll');
    return { fbRatio: fbRatio === null ? null : +fbRatio.toFixed(2), fbRect, pickVisible,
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
    const root = overlay || document.body; // 完成弹层打开时只测弹层，避免把背后的首页文字算进来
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

/* ---------- 解题 ---------- */
async function getNumAnswer(cdp) {
  return await evaluate(cdp, `(() => {
    const m = window.__mathStation;
    if (!m || !Array.isArray(m.levels)) return null;
    const lv = m.levels.find ? m.levels.find(l => l.id === m.state?.current) : null;
    if (!lv || !Array.isArray(lv.rounds)) return null;
    const r = lv.rounds[m.state.round];
    if (!r || r.mode !== 'num') return null;
    return { answer: r.answer, allowNeg: r.allowNeg === true };
  })()`);
}

async function typeNumber(cdp, ans) {
  if (ans < 0) {
    const neg = await evaluate(cdp, `!!document.querySelector('[data-key="±"]')`);
    if (neg) await clickSelector(cdp, '[data-key="±"]', "±", 60);
  }
  for (const ch of String(Math.abs(ans))) {
    await clickSelector(cdp, `[data-key="${ch}"]`, "key " + ch, 45);
  }
  await clickSelector(cdp, '[data-key="ok"]', "ok", 120);
}

async function solveScreen(cdp) {
  const rec = { attempts: [], solved: false, error: null, correctPick: null };
  const info = await screenInfo(cdp);
  try {
    if (info.rowCount > 0) {
      for (let guard = 0; guard < 30; guard++) {
        const s = await screenInfo(cdp);
        if (!s.main?.disabled) break;
        const rowKeys = await evaluate(cdp, `[...new Set([...document.querySelectorAll('[data-row]')].map(b => b.dataset.row))]`);
        let progressed = false;
        for (const key of rowKeys) {
          const rowState = await evaluate(cdp, `(() => {
            const btns = [...document.querySelectorAll('[data-row="${key}"]')];
            return { total: btns.length, locked: btns.length > 0 && btns.every(b => b.disabled),
              opts: btns.map(b => ({text:(b.innerText||b.textContent||'').trim().slice(0,20), disabled:!!b.disabled})) };
          })()`);
          if (rowState.locked) continue;
          for (let j = 0; j < rowState.total; j++) {
            const cur = await evaluate(cdp, `(() => {
              const btns = [...document.querySelectorAll('[data-row="${key}"]')];
              if (!btns.length || btns.every(b => b.disabled)) return {locked:true};
              const b = btns[${j}];
              if (!b || b.disabled) return null;
              b.scrollIntoView({block:'center', inline:'center'});
              const r = b.getBoundingClientRect();
              return {x:r.left+r.width/2, y:r.top+r.height/2, text:(b.innerText||b.textContent||'').trim().slice(0,20), locked:false};
            })()`);
            if (!cur) continue;
            if (cur.locked) break;
            await clickPoint(cdp, cur.x, cur.y);
            rec.attempts.push({ row: key, text: cur.text });
            progressed = true;
            await sleep(110);
            const locked = await evaluate(cdp, `(() => { const btns=[...document.querySelectorAll('[data-row="${key}"]')]; return btns.length>0 && btns.every(b=>b.disabled); })()`);
            if (locked) break;
          }
        }
        if (!progressed) break;
      }
      const s = await screenInfo(cdp);
      rec.solved = !s.main?.disabled;
      if (s.pickRight > 0) rec.correctPick = "rows";
    } else if (info.clickTotal > 0) {
      for (let guard = 0; guard < 14; guard++) {
        const s = await screenInfo(cdp);
        if (!s.main?.disabled) break;
        const idx = await evaluate(cdp, `(() => {
          const els = [...document.querySelectorAll('[data-click]')].filter(e => !e.classList.contains('hit-wrong'));
          if (!els.length) return null;
          const el = els[0];
          el.scrollIntoView({block:'center', inline:'center'});
          const r = el.getBoundingClientRect();
          return {x:r.left+r.width/2, y:r.top+r.height/2, idx:el.dataset.click};
        })()`);
        if (!idx) break;
        await clickPoint(cdp, idx.x, idx.y);
        rec.attempts.push({ click: idx.idx });
        await sleep(110);
      }
      const s = await screenInfo(cdp);
      rec.solved = !s.main?.disabled;
    } else if (info.numpad) {
      const a = await getNumAnswer(cdp);
      if (!a || typeof a.answer !== "number") throw new Error("无法读取 num 答案");
      await typeNumber(cdp, a.answer);
      const s = await screenInfo(cdp);
      rec.solved = !s.main?.disabled;
      rec.answer = a.answer;
    } else if (info.choiceTotal > 0) {
      for (let i = 0; i < info.choiceTotal; i++) {
        const s = await screenInfo(cdp);
        if (!s.main?.disabled) break;
        const btn = await evaluate(cdp, `(() => {
          const el = document.querySelector('[data-opt="${i}"]');
          if (!el || el.disabled) return null;
          el.scrollIntoView({block:'center', inline:'center'});
          const r = el.getBoundingClientRect();
          return {x:r.left+r.width/2, y:r.top+r.height/2, text:(el.innerText||el.textContent||'').trim().slice(0,40)};
        })()`);
        if (!btn) continue;
        await clickPoint(cdp, btn.x, btn.y);
        rec.attempts.push({ opt: i, text: btn.text });
        await sleep(100);
      }
      const s = await screenInfo(cdp);
      rec.solved = !s.main?.disabled;
      if (s.pickRight > 0) {
        rec.correctPick = await evaluate(cdp, `(() => { const e=[...document.querySelectorAll('[data-opt].pick-right')][0]; return e?Number(e.dataset.opt):null; })()`);
      }
    } else {
      throw new Error("未知交互类型（无 data-opt/data-row/data-click/data-key）");
    }
  } catch (e) { rec.error = e.message; }
  return rec;
}

function addIssue(list, stationNo, levelIdx, roundIdx, stageIdx, type, desc, evidence) {
  list.push({ station: stationNo, level: levelIdx, round: roundIdx, stage: stageIdx, type, desc, evidence });
}

/* ---------- 单站验收 ---------- */
async function verifyStation(file, no) {
  const url = "file://" + encodeURI(path.join(ROOT, file));
  const { cdp, targetId } = await newPage(url);
  // 清空 localStorage 后重载，保证从 0 开始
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
    correctHighlightOk: 0, correctHighlightFail: [],
    completionModals: 0, completionFail: [],
    refresh: null,
    overflowChecks: 0, overflowMaxPx: 0, overflowIssues: [],
    textClipped: [], textOverlaps: [], textCheckScreens: 0,
    consoleErrors: [], consoleWarnings: [],
    screenshots: [], issues: [], roundsDetail: [],
    error: null
  };
  const shots = async name => { const p = await shot(cdp, name); result.screenshots.push(path.basename(p)); return p; };
  const issueShot = async (name) => { const p = await shots(name); return "chrome-verify/verify-stations/" + path.basename(p); };
  const seenText = new Set();
  const parseLabel = label => {
    const m1 = /^L(\d+)R(\d+)/.exec(label);
    if (m1) return { level: Number(m1[1]), round: Number(m1[2]) };
    const m2 = /^L(\d+)/.exec(label);
    if (m2) return { level: Number(m2[1]), round: 0 };
    return { level: 0, round: 0 };
  };
  const collectScreen = async (label, capture) => {
    const m = await measure(cdp);
    result.overflowChecks++;
    result.overflowMaxPx = Math.max(result.overflowMaxPx, m.maxRight);
    if (m.docOverflow || m.visibleOffenders.length) {
      const key = "overflow|" + label;
      if (!reached.has(key)) {
        reached.add(key);
        const shotPath = await issueShot(`${no}-overflow-${label}.png`);
        addIssue(result.issues, no, parseLabel(label).level, parseLabel(label).round, 0, "横向溢出", `页面横向溢出 ${m.docOverflow ? "docScrollWidth=" + m.docScrollWidth : "元素越界"}；最大越界 ${m.maxRight}px；越界元素 ${m.visibleOffenders.length} 个（${label}）`, shotPath);
        result.overflowIssues.push({ label, ...m, shot: shotPath });
        result.pass = false;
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
      addIssue(result.issues, no, parseLabel(label).level, parseLabel(label).round, 0, "文字截断", `${c.tag}.${c.cls} 文字「${c.text}」scroll ${c.sw}x${c.sh} > client ${c.cw}x${c.ch}（${label}）`, shotPath);
    }
    for (const o of ti.overlaps) {
      const k = "ov|" + o.acls + "|" + o.a + "|" + o.bcls + "|" + o.b;
      if (seenText.has(k)) continue;
      seenText.add(k);
      result.textOverlaps.push({ ...o, label });
      const shotPath = await issueShot(`${no}-overlap-${label}.png`);
      addIssue(result.issues, no, parseLabel(label).level, parseLabel(label).round, 0, "文字重叠", `「${o.a}」与「${o.b}」重叠 ${Math.round(o.ratio * 100)}%（${label}）`, shotPath);
    }
    if (capture) await shots(capture);
  };
  const reached = new Set();

  try {
    const home = await screenInfo(cdp);
    result.title = (await evaluate(cdp, `document.title`)) || "";
    result.levels = home.levels;
    await shots(`${no}-home.png`);
    await collectScreen("home", null);

    // 打开第 1 关
    const firstId = await evaluate(cdp, `document.querySelector('.station')?.dataset.id`);
    if (!firstId) throw new Error("首页没有关卡卡片");
    await clickSelector(cdp, `.station[data-id="${firstId}"]`, "open level 1", 350);

    let modalHandled = 0;
    for (let li = 0; li < 5; li++) {
      const levelEntry = await screenInfo(cdp);
      if (!levelEntry.level) throw new Error(`第 ${li + 1} 关未打开`);
      await collectScreen(`L${li + 1}-entry`, `L${li + 1}-entry-${no}.png`);
      if (levelEntry.dots.length !== 3) {
        addIssue(result.issues, no, li + 1, 0, 0, "轮次数量异常", `轮次圆点为 ${levelEntry.dots.length} 个，预期 3 个`, null);
        result.pass = false;
      }

      let lastRound = -1, lastStage = -1, screensInLevel = 0;
      for (let step = 0; step < 12; step++) {
        const s = await screenInfo(cdp);
        if (s.overlay) break;
        if (!s.level) break;
        const round = typeof s.round === "number" ? s.round : [...s.dots].findIndex(c => c.includes("now"));
        const stage = typeof s.stage === "number" ? s.stage : 0;
        const isNewScreen = round !== lastRound || stage !== lastStage;
        if (isNewScreen) {
          lastRound = round; lastStage = stage; screensInLevel++;
          result.roundsDetail.push({ level: li + 1, round: round + 1, stage: stage + 1, title: s.missionTitle, mainDisabledAtEntry: !!s.main?.disabled });
          // 1) 进入时主按钮锁定
          if (s.main?.disabled) result.mainLockedAtEntry++;
          else {
            result.mainLockedViolations.push({ level: li + 1, round: round + 1, stage: stage + 1, label: s.main?.label });
            const shotPath = await issueShot(`${no}-unlocked-L${li + 1}R${round + 1}S${stage + 1}.png`);
            addIssue(result.issues, no, li + 1, round + 1, stage + 1, "主按钮未锁定", `进入本轮时主按钮可点击：${s.main?.label}`, shotPath);
            result.pass = false;
          }
          // 2) 未作答点击不前进
          if (s.main?.disabled) {
            result.noAdvanceTests++;
            const before = sig(await screenInfo(cdp));
            try { await clickSelector(cdp, "#mainBtn", "locked main", 120); } catch {}
            const after = sig(await screenInfo(cdp));
            if (before !== after) {
              result.noAdvanceViolations.push({ level: li + 1, round: round + 1, stage: stage + 1 });
              const shotPath = await issueShot(`${no}-advanced-locked-L${li + 1}R${round + 1}S${stage + 1}.png`);
              addIssue(result.issues, no, li + 1, round + 1, stage + 1, "未作答可前进", "主按钮锁定状态下点击后界面仍前进", shotPath);
              result.pass = false;
            }
          }
        }
        // 3) 解题
        const solve = await solveScreen(cdp);
        if (!solve.solved) {
          const shotPath = await issueShot(`${no}-stuck-L${li + 1}R${round + 1}S${stage + 1}.png`);
          addIssue(result.issues, no, li + 1, round + 1, stage + 1, "无法完成本轮", solve.error || `已尝试 ${solve.attempts.length} 次仍未解锁继续按钮`, shotPath);
          result.pass = false;
          throw new Error(`第 ${li + 1} 关第 ${round + 1} 轮无法完成：${solve.error || "未解锁"}`);
        }
        result.rounds++;
        const solved = await screenInfo(cdp);
        // 3.5) 答对反馈/高亮是否真的在可视区
        const vis = await visibilityInfo(cdp);
        result.feedbackVisibility = result.feedbackVisibility || [];
        result.feedbackVisibility.push({ level: li + 1, round: round + 1, stage: stage + 1, ...vis });
        if (vis.fbRatio !== null && vis.fbRatio < 0.9) {
          const shotPath = await issueShot(`${no}-fbhidden-L${li + 1}R${round + 1}S${stage + 1}.png`);
          addIssue(result.issues, no, li + 1, round + 1, stage + 1, "答对反馈不在可视区", `反馈仅 ${Math.round(vis.fbRatio * 100)}% 在可视区（rect ${JSON.stringify(vis.fbRect)}，scrollTop ${vis.scrollTop}/${vis.scrollHeight}，视口 ${vis.clientHeight}）`, shotPath);
          result.pass = false;
        }
        if (vis.pickVisible === false) {
          const shotPath = await issueShot(`${no}-pickhidden-L${li + 1}R${round + 1}S${stage + 1}.png`);
          addIssue(result.issues, no, li + 1, round + 1, stage + 1, "正确选项高亮不在可视区", `答对后 .pick-right 不在可视区（scrollTop ${vis.scrollTop}/${vis.scrollHeight}，视口 ${vis.clientHeight}）`, shotPath);
          result.pass = false;
        }
        // 4) 答对反馈
        const fbText = solved.feedback?.text || "";
        const fbGood = /对了|答对|明白|找到|分好|正确|真好/.test(fbText) && /good/.test(solved.feedback?.cls || "");
        if (fbGood) result.correctFeedbackOk++;
        else {
          result.correctFeedbackFail.push({ level: li + 1, round: round + 1, stage: stage + 1, fb: fbText, cls: solved.feedback?.cls });
          const shotPath = await issueShot(`${no}-fbfail-L${li + 1}R${round + 1}S${stage + 1}.png`);
          addIssue(result.issues, no, li + 1, round + 1, stage + 1, "答对反馈异常", `反馈文字/样式不匹配：${fbText} / ${solved.feedback?.cls}`, shotPath);
          result.pass = false;
        }
        // 5) 正确选项高亮
        if (solved.rowCount > 0 || (solved.choiceTotal > 0 && !solved.numpad)) {
          if (solved.pickRight > 0) result.correctHighlightOk++;
          else {
            result.correctHighlightFail.push({ level: li + 1, round: round + 1, stage: stage + 1 });
            const shotPath = await issueShot(`${no}-hlfail-L${li + 1}R${round + 1}S${stage + 1}.png`);
            addIssue(result.issues, no, li + 1, round + 1, stage + 1, "正确选项未高亮", "答对后没有 .pick-right 高亮", shotPath);
            result.pass = false;
          }
        }
        // 6) 继续
        await collectScreen(`L${li + 1}R${round + 1}-solved`, null);
        await clickSelector(cdp, "#mainBtn", "main continue", 260);
      }

      const afterLevel = await screenInfo(cdp);
      if (!afterLevel.overlay) {
        addIssue(result.issues, no, li + 1, lastRound + 1, lastStage + 1, "完成弹层缺失", "完成 3 轮后没有出现完成弹层", await issueShot(`${no}-nomodal-L${li + 1}.png`));
        result.pass = false;
        break;
      }
      result.completionModals++;
      const c = afterLevel.completion || {};
      const modalOk = !!(c.kicker && c.title && c.body && c.take && c.next);
      if (!modalOk) {
        addIssue(result.issues, no, li + 1, 3, 0, "完成弹层内容缺失", JSON.stringify(c).slice(0, 300), await issueShot(`${no}-modalbare-L${li + 1}.png`));
        result.pass = false;
      }
      await shots(`${no}-L${li + 1}-modal.png`);
      await collectScreen(`L${li + 1}-modal`, null);
      result.completionFail.push({ level: li + 1, ok: modalOk, kicker: c.kicker, next: c.next });
      if (screensInLevel < 3) {
        addIssue(result.issues, no, li + 1, screensInLevel, 0, "轮次不足", `本关只完成 ${screensInLevel} 个作答界面，预期至少 3 轮`, null);
        result.pass = false;
      }
      await clickSelector(cdp, "#compNext", "modal next", 350);
      modalHandled++;
    }

    // 全部完成后应回到首页
    await waitFor(cdp, `!!document.querySelector('.home')`, 2000);
    const doneHome = await screenInfo(cdp);
    if (!doneHome.home) {
      addIssue(result.issues, no, 5, 3, 0, "未返回首页", "完成第 5 关后没有回到首页", await issueShot(`${no}-nohome.png`));
      result.pass = false;
    }
    await shots(`${no}-home-done.png`);
    await collectScreen("home-done", null);
    result.progressAfterDone = { label: doneHome.progressLabel, doneCards: doneHome.doneCards };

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
      addIssue(result.issues, no, 5, 3, 0, "刷新后进度丢失", `完成时 ${doneHome.progressLabel} / ${doneHome.doneCards} 关；刷新后 ${reloadHome.progressLabel} / ${reloadHome.doneCards} 关`, "chrome-verify/verify-stations/" + path.basename(await shot(cdp, `${no}-refresh-fail.png`)));
      result.pass = false;
    }

    // 答错路径探测：重开第 1 关第 1 轮
    const reopenLevel1 = async () => {
      const h = await screenInfo(cdp);
      if (!h.home) {
        if (h.overlay) { try { await clickSelector(cdp, "#compNext", "close modal", 300); } catch {} }
        else { try { await clickSelector(cdp, "#backBtn", "back", 300); } catch {} }
      }
      await waitFor(cdp, `!!document.querySelector('.home')`, 2000);
      const id = await evaluate(cdp, `document.querySelector('.station')?.dataset.id`);
      await clickSelector(cdp, `.station[data-id="${id}"]`, "open level 1", 350);
    };
    const knownCorrect = () => evaluate(cdp, `(() => {
      const m = window.__mathStation;
      if (m && Array.isArray(m.levels) && m.levels[0]?.rounds) {
        const lv = m.levels.find(l => l.id === m.state.current);
        const r = lv?.rounds?.[m.state.round ?? 0];
        if (r && typeof r.answer === 'number') return r.answer;
      }
      if (window.__LEVELS__ && window.__LEVELS__[0]?.rounds) {
        const r = window.__LEVELS__[0].rounds[0];
        if (typeof r.correct === 'number') return r.correct;
      }
      if (m && m.config && m.config.levels) {
        const lv = m.config.levels.find(l => l.id === m.state.current);
        const st = lv?.rounds?.[0]; const g = st?.stages ? st.stages[0] : st;
        if (typeof g?.correct === 'number') return g.correct;
      }
      return null;
    })()`);
    await reopenLevel1();
    const probe = await screenInfo(cdp);
    let wrongOk = false, wrongDetail = {};
    if (probe.choiceTotal > 0 && probe.rowCount === 0) {
      const correct = await knownCorrect();
      const candidates = correct === null
        ? Array.from({ length: probe.choiceTotal }, (_, i) => i)
        : [correct === 0 ? 1 : 0];
      for (const idx of candidates) {
        const btn = await evaluate(cdp, `(() => { const el=document.querySelector('[data-opt="${idx}"]'); if(!el||el.disabled) return null; el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,text:(el.innerText||'').trim().slice(0,30)}; })()`);
        if (!btn) continue;
        await clickPoint(cdp, btn.x, btn.y);
        await sleep(200);
        const w = await screenInfo(cdp);
        if (w.main?.disabled) {
          wrongDetail = { correctIndex: correct, clicked: idx, text: btn.text, fb: w.feedback?.text, cls: w.feedback?.cls, mainDisabled: true };
          wrongOk = /warn/.test(w.feedback?.cls || "");
          break;
        }
        await reopenLevel1(); // 点中了正确项，重开后再试另一个
      }
      if (!wrongOk) {
        addIssue(result.issues, no, 1, 1, 0, "答错路径异常", `点击错误选项后未出现 warn 反馈：${JSON.stringify(wrongDetail)}`, null);
        result.pass = false;
      }
    } else if (probe.rowCount > 0) {
      const rowKeys = await evaluate(cdp, `[...new Set([...document.querySelectorAll('[data-row]')].map(b => b.dataset.row))]`);
      const rk = rowKeys[0];
      const n = await evaluate(cdp, `document.querySelectorAll('[data-row="${rk}"]').length`);
      for (let j = 0; j < n; j++) {
        const btn = await evaluate(cdp, `(() => { const btns=[...document.querySelectorAll('[data-row="${rk}"]')]; const el=btns[${j}]; if(!el||el.disabled) return null; el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,text:(el.innerText||'').trim().slice(0,20)}; })()`);
        if (!btn) continue;
        await clickPoint(cdp, btn.x, btn.y);
        await sleep(200);
        const w = await screenInfo(cdp);
        if (/warn/.test(w.feedback?.cls || "")) {
          wrongDetail = { clicked: btn.text, row: rk, fb: w.feedback?.text, cls: w.feedback?.cls, mainDisabled: w.main?.disabled };
          wrongOk = !!w.main?.disabled;
          break;
        }
        await reopenLevel1();
      }
      if (!wrongOk) {
        addIssue(result.issues, no, 1, 1, 0, "答错路径异常", `点击错误判断后未出现 warn 反馈：${JSON.stringify(wrongDetail)}`, null);
        result.pass = false;
      }
    } else if (probe.clickTotal > 0) {
      const correct = await knownCorrect();
      const vals = await evaluate(cdp, `[...new Set([...document.querySelectorAll('[data-click]')].map(e => e.dataset.click))]`);
      const candidates = (correct === null ? vals : vals.filter(v => Number(v) !== correct)).slice(0, 4);
      for (const val of candidates) {
        const btn = await evaluate(cdp, `(() => { const el=document.querySelector('[data-click="${val}"]'); if(!el) return null; el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,text:el.dataset.click}; })()`);
        if (!btn) continue;
        await clickPoint(cdp, btn.x, btn.y);
        await sleep(200);
        const w = await screenInfo(cdp);
        if (w.main?.disabled && /warn/.test(w.feedback?.cls || "")) {
          wrongDetail = { clicked: val, fb: w.feedback?.text, cls: w.feedback?.cls, mainDisabled: true };
          wrongOk = true;
          break;
        }
        await reopenLevel1();
      }
      if (!wrongOk) {
        addIssue(result.issues, no, 1, 1, 0, "答错路径异常", `点击错误图形后未出现 warn 反馈：${JSON.stringify(wrongDetail)}`, null);
        result.pass = false;
      }
    } else if (probe.numpad) {
      const a = await getNumAnswer(cdp);
      if (a) {
        const wrongAns = a.answer === 0 ? 1 : a.answer + 1;
        await typeNumber(cdp, wrongAns);
        await sleep(180);
        const w = await screenInfo(cdp);
        wrongDetail = { answer: a.answer, typed: wrongAns, fb: w.feedback?.text, cls: w.feedback?.cls, mainDisabled: w.main?.disabled };
        wrongOk = /warn/.test(w.feedback?.cls || "") && !!w.main?.disabled;
        if (!wrongOk) {
          addIssue(result.issues, no, 1, 1, 0, "答错路径异常", `输入错误答案后反馈/锁定异常：${JSON.stringify(wrongDetail)}`, null);
          result.pass = false;
        }
      }
    }
    if (wrongOk) {
      const wv = await visibilityInfo(cdp);
      wrongDetail.fbRatio = wv.fbRatio;
      if (wv.fbRatio !== null && wv.fbRatio < 0.9) {
        addIssue(result.issues, no, 1, 1, 0, "答错反馈不在可视区", `点击错误选项后反馈仅 ${Math.round(wv.fbRatio * 100)}% 在可视区`, "chrome-verify/verify-stations/" + path.basename(await shot(cdp, `${no}-wrong-hidden.png`)));
        result.pass = false;
      }
    }
    result.wrongPath = { ok: wrongOk, ...wrongDetail, shot: "chrome-verify/verify-stations/" + path.basename(await shot(cdp, `${no}-wrong-path.png`)) };
    if (!wrongOk) result.pass = false;
    try { await clickSelector(cdp, "#backBtn", "back home", 300); } catch {}

    // console
    const errs = collectErrors(cdp);
    result.consoleErrors = errs.filter(e => e.type === "exception" || e.type === "console.error" || e.type === "log.error");
    result.consoleWarnings = errs.filter(e => e.type === "console.warning" || e.type === "log.warning");
    if (result.consoleErrors.length) {
      result.pass = false;
      addIssue(result.issues, no, 0, 0, 0, "console 报错/异常", JSON.stringify(result.consoleErrors).slice(0, 500), null);
    }
    if (result.textClipped.length || result.textOverlaps.length) result.pass = false;

  } catch (e) {
    result.error = e.message;
    result.pass = false;
    result.issues.push({ station: no, level: 0, round: 0, stage: 0, type: "验收中断", desc: e.message, evidence: null });
  } finally {
    result.durationMs = Date.now() - t0;
    result.issues = result.issues.map(i => ({ ...i }));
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
    console.log(`${r.pass ? "PASS" : "FAIL"} | 关卡 ${r.levels} | 作答界面 ${r.rounds} | 弹层 ${r.completionModals} | 溢出 ${r.overflowMaxPx}px | console ${r.consoleErrors.length} | 截断 ${r.textClipped.length} | 重叠 ${r.textOverlaps.length} | ${Math.round(r.durationMs / 1000)}s`);
    if (r.error) console.log("  ERROR:", r.error);
  }
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(results, null, 2));
  console.log("\nDONE " + results.length);
} catch (e) {
  console.error("FATAL", e);
  fs.writeFileSync(path.join(OUT, "summary-fatal.json"), JSON.stringify(results, null, 2));
  process.exitCode = 1;
} finally {
  await sleep(300);
  chrome.kill("SIGKILL");
}
