import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/verify-thick");
const PORT = 9444;
const PROFILE = path.join(ROOT, "chrome-verify/verify-thick-profile");
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const FILES = {
  skeleton: "file://" + path.join(ROOT, "数学发明家-课程骨架.html"),
  prototype: "file://" + path.join(ROOT, "数学发明家-互动原型.html")
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--window-size=375,667",
  "--no-first-run", "--no-default-browser-check",
  "--disable-gpu", "--disable-dev-shm-usage",
  "--allow-file-access-from-files",
  "--hide-scrollbars",
  "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", d => { if (process.env.CHROME_LOG) process.stderr.write(d); });

async function httpJson(url, method = "GET") {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(url, { method });
      return await r.json();
    } catch (e) { await sleep(250); }
  }
  throw new Error("Chrome CDP not reachable: " + url);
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
          if (m.error) reject(new Error(JSON.stringify(m.error)));
          else resolve(m.result);
        } else if (m.method) {
          this.events.push(m);
        }
      };
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error("Timeout " + method)); }
      }, 20000);
    });
  }
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const res = await cdp.send("Runtime.evaluate", {
    expression, returnByValue: true, awaitPromise, userGesture: true
  });
  if (res.exceptionDetails) throw new Error("Eval error: " + JSON.stringify(res.exceptionDetails));
  return res.result.value;
}

async function clickSelector(cdp, selector, label, optional = false) {
  const box = await evaluate(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({block: 'center', inline: 'center'});
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return {x: r.left + r.width/2, y: r.top + r.height/2, w: r.width, h: r.height,
            text: (el.textContent || '').trim().slice(0,40), disabled: !!el.disabled};
  })()`);
  if (!box) {
    if (optional) return null;
    throw new Error(`[${label}] element not found/visible: ${selector}`);
  }
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", {
      type, x: box.x, y: box.y, button: "left", clickCount: 1
    });
  }
  await sleep(180);
  return box;
}

async function clickAt(cdp, x, y) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  await sleep(180);
}

async function setRange(cdp, selector, value, label) {
  const box = await evaluate(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({block: 'center', inline: 'center'});
    const r = el.getBoundingClientRect();
    return {left: r.left, width: r.width, top: r.top, height: r.height,
            min: Number(el.min), max: Number(el.max), value: Number(el.value)};
  })()`);
  if (!box) throw new Error(`[${label}] range not found: ${selector}`);
  const frac = (value - box.min) / (box.max - box.min);
  const x = box.left + Math.min(0.98, Math.max(0.02, frac)) * box.width;
  const y = box.top + box.height / 2;
  await clickAt(cdp, x, y);
  // 真实方向键微调到精确值（仍是真实交互）
  let cur = Number(await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)}).value`));
  for (let i = 0; i < 200 && cur !== value; i++) {
    const key = cur < value ? "ArrowRight" : "ArrowLeft";
    const vk = cur < value ? 39 : 37;
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(25);
    cur = Number(await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)}).value`));
  }
  return cur;
}

async function shot(cdp, name, fullPage = false) {
  const params = { format: "png", captureBeyondViewport: fullPage };
  if (fullPage) {
    const m = await cdp.send("Page.getLayoutMetrics");
    const cs = m.cssContentSize || m.contentSize;
    params.clip = { x: 0, y: 0, width: 375, height: Math.ceil(cs.height), scale: 1 };
  }
  const r = await cdp.send("Page.captureScreenshot", params);
  const p = path.join(OUT, name);
  fs.writeFileSync(p, Buffer.from(r.data, "base64"));
  return p;
}

async function measure(cdp) {
  return await evaluate(cdp, `(() => {
    const vw = document.documentElement.clientWidth;
    const de = document.documentElement, b = document.body;
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (r.right > vw + 0.6 || r.left < -0.6) {
        let p = el.parentElement, inScroller = false;
        while (p) {
          const ps = getComputedStyle(p);
          if (ps.overflowX === 'auto' || ps.overflowX === 'scroll') { inScroller = true; break; }
          p = p.parentElement;
        }
        offenders.push({tag: el.tagName.toLowerCase(), cls: (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className) || '',
          id: el.id || '', right: Math.round(r.right*10)/10, left: Math.round(r.left*10)/10,
          w: Math.round(r.width*10)/10, inScroller});
      }
    }
    const scrollers = [];
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) {
        scrollers.push({tag: el.tagName.toLowerCase(), cls: typeof el.className === 'string' ? el.className : '', id: el.id || '',
          scrollWidth: el.scrollWidth, clientWidth: el.clientWidth});
      }
    }
    return {
      viewportWidth: vw, innerWidth: window.innerWidth,
      docScrollWidth: de.scrollWidth, bodyScrollWidth: b.scrollWidth,
      docOverflow: de.scrollWidth > vw + 1,
      offenders: offenders.slice(0, 40),
      offendersOutsideScroller: offenders.filter(o => !o.inScroller).slice(0, 40),
      internalScrollers: scrollers
    };
  })()`);
}

async function textIssues(cdp) {
  return await evaluate(cdp, `(() => {
    const trunc = [], overlap = [];
    const leaves = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue;
      const txt = (el.textContent || '').trim();
      if (!txt) continue;
      if (el === document.body || el === document.documentElement) continue;
      if (el.scrollWidth > el.clientWidth + 1 && (cs.overflowX === 'hidden' || cs.overflowX === 'clip')) {
        trunc.push({kind:'x', tag:el.tagName.toLowerCase(), cls: typeof el.className==='string'?el.className:'',
          text: txt.slice(0,28), sw: el.scrollWidth, cw: el.clientWidth, textOverflow: cs.textOverflow});
      }
      if (el.scrollHeight > el.clientHeight + 2 && (cs.overflowY === 'hidden' || cs.overflowY === 'clip')) {
        trunc.push({kind:'y', tag:el.tagName.toLowerCase(), cls: typeof el.className==='string'?el.className:'',
          text: txt.slice(0,28), sh: el.scrollHeight, ch: el.clientHeight});
      }
      if (el.children.length === 0 && txt.length <= 40) {
        const pos = cs.position;
        leaves.push({el, r, txt, pos, tag: el.tagName.toLowerCase()});
      }
    }
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i+1; j < leaves.length; j++) {
        const a = leaves[i], b = leaves[j];
        if (a.pos === 'static' && b.pos === 'static') continue;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ix = Math.min(a.r.right,b.r.right) - Math.max(a.r.left,b.r.left);
        const iy = Math.min(a.r.bottom,b.r.bottom) - Math.max(a.r.top,b.r.top);
        if (ix <= 6 || iy <= 4) continue;
        const inter = ix*iy;
        const minArea = Math.min(a.r.width*a.r.height, b.r.width*b.r.height);
        if (minArea > 0 && inter/minArea > 0.25) {
          overlap.push({a:a.txt.slice(0,20), b:b.txt.slice(0,20), acls: (typeof a.el.className==='string'?a.el.className:''),
            bcls: (typeof b.el.className==='string'?b.el.className:''), ratio: Math.round(inter/minArea*100)/100});
        }
      }
    }
    return {truncated: trunc.slice(0,40), overlaps: overlap.slice(0,40)};
  })()`);
}

function collectErrors(cdp) {
  const errs = [];
  for (const e of cdp.events) {
    if (e.method === "Runtime.exceptionThrown") {
      const d = e.params.exceptionDetails;
      errs.push({ type: "exception", text: d.text, desc: d.exception && d.exception.description });
    } else if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) {
      errs.push({ type: "console." + e.params.type, text: e.params.args.map(a => a.value ?? a.description ?? a.type).join(" ") });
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
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 375, height: 667, deviceScaleFactor: 2, mobile: true
  });
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 80; i++) {
    const ready = await evaluate(cdp, `document.readyState`).catch(() => "loading");
    if (ready === "complete") break;
    await sleep(100);
  }
  await sleep(900);
  return { cdp, targetId: t.id };
}

const report = {
  meta: {
    viewport: "375x667 @ DPR 2",
    chrome: CHROME,
    startedAt: new Date().toISOString(),
    files: FILES
  },
  skeleton: {},
  prototype: { home: {}, levels: {}, persistence: {}, errors: [], metrics: [] },
  issues: []
};
const addIssue = (o) => report.issues.push(o);

try {
  /* ==================== 1. 课程骨架 ==================== */
  {
    const { cdp } = await newPage(FILES.skeleton);
    await sleep(700);
    const m = await measure(cdp);
    const ti = await textIssues(cdp);
    report.skeleton = {
      metrics: m,
      textIssues: ti,
      errors: collectErrors(cdp),
      screenshots: []
    };
    report.skeleton.screenshots.push(await shot(cdp, "skeleton-viewport.png"));
    report.skeleton.screenshots.push(await shot(cdp, "skeleton-full.png", true));
    await evaluate(cdp, `window.scrollTo({top: document.documentElement.scrollHeight * 0.5, behavior:'instant'})`);
    await sleep(400);
    report.skeleton.screenshots.push(await shot(cdp, "skeleton-mid.png"));
    await evaluate(cdp, `window.scrollTo({top: document.querySelector('#map').offsetTop - 12, behavior:'instant'})`);
    await sleep(500);
    report.skeleton.mapScrollY = await evaluate(cdp, `Math.round(window.scrollY)`);
    report.skeleton.screenshots.push(await shot(cdp, "skeleton-map.png"));
    await evaluate(cdp, `(() => { const w = document.querySelector('#map .table-wrap') || document.querySelector('.table-wrap'); if(w) w.scrollLeft = w.scrollWidth; return w ? {sw:w.scrollWidth, cw:w.clientWidth, sl:w.scrollLeft} : null; })()`);
    await sleep(300);
    report.skeleton.mapTableScrolled = await evaluate(cdp, `(() => { const w = document.querySelector('#map .table-wrap') || document.querySelector('.table-wrap'); return w ? {sw:w.scrollWidth, cw:w.clientWidth, sl:w.scrollLeft} : null; })()`);
    report.skeleton.screenshots.push(await shot(cdp, "skeleton-map-table-scrolled.png"));
    report.skeleton.mapMetrics = await measure(cdp);
    report.skeleton.mapTextIssues = await textIssues(cdp);
    await evaluate(cdp, `window.scrollTo({top: document.documentElement.scrollHeight, behavior:'instant'})`);
    await sleep(400);
    report.skeleton.screenshots.push(await shot(cdp, "skeleton-bottom.png"));
    report.skeleton.errors = collectErrors(cdp);

    if (m.docOverflow) addIssue({file:"课程骨架", type:"横向溢出", detail:`documentElement.scrollWidth=${m.docScrollWidth} > viewport ${m.viewportWidth}`, offenders:m.offendersOutsideScroller});
    if (m.offendersOutsideScroller.length) addIssue({file:"课程骨架", type:"元素超出视口(非内部滚动)", detail:JSON.stringify(m.offendersOutsideScroller.slice(0,8))});
    if (ti.truncated.length) addIssue({file:"课程骨架", type:"文字截断(启发式)", detail:JSON.stringify(ti.truncated.slice(0,10))});
    if (ti.overlaps.length) addIssue({file:"课程骨架", type:"文字重叠(启发式)", detail:JSON.stringify(ti.overlaps.slice(0,10))});
    if (report.skeleton.errors.length) addIssue({file:"课程骨架", type:"控制台报错/异常", detail:JSON.stringify(report.skeleton.errors)});

    await cdp.send("Target.closeTarget", { targetId: (await cdp.send("Target.getTargetInfo")).targetInfo.targetId });
    cdp.ws.close();
  }

  /* ==================== 2. 互动原型 ==================== */
  const { cdp } = await newPage(FILES.prototype);
  await sleep(700);

  const dots = async () => evaluate(cdp, `(() => {
    const rs = document.querySelectorAll('.rounds i');
    return {total: rs.length, on: document.querySelectorAll('.rounds i.on').length, now: document.querySelectorAll('.rounds i.now').length};
  })()`);
  const feedback = async () => evaluate(cdp, `(() => {const f=document.querySelector('#feedback'); return f?{text:f.innerText.trim(), cls:f.className}:null;})()`);
  const missionTitle = async () => evaluate(cdp, `document.querySelector('.mission h2')?.textContent?.trim()`);
  const mainDisabled = async () => evaluate(cdp, `document.querySelector('#mainBtn') ? document.querySelector('#mainBtn').disabled : null`);

  report.prototype.home.screenshots = [];
  report.prototype.home.screenshots.push(await shot(cdp, "proto-home.png"));
  report.prototype.home.metrics = await measure(cdp);
  report.prototype.home.stations = await evaluate(cdp, `document.querySelectorAll('.station').length`);
  report.prototype.home.doneStations = await evaluate(cdp, `document.querySelectorAll('.station.done').length`);
  report.prototype.home.progressLabel = await evaluate(cdp, `document.querySelector('.progress-label')?.textContent`);

  const snapMetrics = async (label) => {
    const m = await measure(cdp);
    report.prototype.metrics.push({ label, viewportWidth:m.viewportWidth, docScrollWidth:m.docScrollWidth,
      docOverflow:m.docOverflow, offendersOutside:m.offendersOutsideScroller.length,
      offenders:m.offendersOutsideScroller.slice(0,6), scrollers:m.internalScrollers });
    if (m.docOverflow) addIssue({file:"互动原型", type:"横向溢出", where:label, detail:`docScrollWidth=${m.docScrollWidth} > ${m.viewportWidth}`});
    return m;
  };
  const checkText = async (label) => {
    const ti = await textIssues(cdp);
    if (ti.truncated.length) addIssue({file:"互动原型", type:"文字截断(启发式)", where:label, detail:ti.truncated.slice(0,8)});
    if (ti.overlaps.length) addIssue({file:"互动原型", type:"文字重叠(启发式)", where:label, detail:ti.overlaps.slice(0,8)});
    return ti;
  };

  const BACK_HOME = async () => {
    const overlay = await evaluate(cdp, `!!document.querySelector('#overlay')`);
    if (overlay) {
      const hasHome = await evaluate(cdp, `!!document.querySelector('#compHome')`);
      if (hasHome) await clickSelector(cdp, "#compHome", "close completion to home");
      else await evaluate(cdp, `document.querySelector('#modalRoot').innerHTML=''`);
      await sleep(500);
    }
    if (!(await evaluate(cdp, `!!document.querySelector('.home')`))) {
      await evaluate(cdp, `location.reload()`);
      await sleep(1300);
    }
  };

  async function beginLevel(id, index) {
    await clickSelector(cdp, `.station[data-id="${id}"]`, "open " + id);
    await sleep(500);
    const lv = report.prototype.levels[id] = report.prototype.levels[id] || {index, rounds: [], errors: []};
    lv.docTitle = await missionTitle();
    return lv;
  }

  async function finishRound(lv, id, r, actionSummary) {
    // 记录轮次圆点（应在进入本轮时即等于 r+1）
    const d = await dots();
    const fb = await feedback();
    const dis = await mainDisabled();
    const rec = { round: r + 1, title: await missionTitle(), action: actionSummary,
      dots: d, feedback: fb, mainDisabledBeforeAdvance: dis, ok: true, problems: [] };
    rec.screenshot = await shot(cdp, `proto-${id}-r${r+1}.png`);
    if (d.total !== 5) { rec.ok = false; rec.problems.push(`轮次圆点总数=${d.total}（期望 5）`); }
    if (d.on !== r + 1) { rec.ok = false; rec.problems.push(`当前点亮的圆点=${d.on}（期望 ${r + 1}）`); }
    if (!fb || !fb.text) { rec.ok = false; rec.problems.push("中间反馈为空"); }
    if (dis) { rec.ok = false; rec.problems.push("继续按钮仍为禁用（本轮未真正达成）"); }
    if (!rec.ok) addIssue({ file:"互动原型", type:"轮次校验失败", where:`${id} 第${r+1}轮`, detail:rec.problems });
    lv.rounds.push(rec);
    return rec;
  }

  async function pressMain(lv, id, r) {
    const before = await evaluate(cdp, `!!document.querySelector('#overlay')`);
    await clickSelector(cdp, "#mainBtn", `${id} r${r+1} main`);
    await sleep(650);
    const after = await evaluate(cdp, `!!document.querySelector('#overlay')`);
    if (!after) { /* 尚未完成 */ }
    return { before, after };
  }

  /* ---- 实验 01 负数 ---- */
  {
    const lv = await beginLevel("negative", 0);
    const starts = [2, -2, 0, -3, 1];
    const targets = [-2, 2, -3, -1, -3];
    const quizCorrect = [null, 1, 1, 0, 1];
    await snapMetrics("01 进入");
    lv.screenshots = [await shot(cdp, "proto-01-start.png")];
    for (let r = 0; r < 5; r++) {
      const readFloor = async () => {
        const t = await evaluate(cdp, `document.querySelector('#floorRead')?.textContent || ''`);
        return Number(t.replace('−', '-').match(/-?\d+/)?.[0] ?? NaN);
      };
      let guard = 0;
      let cur = await readFloor();
      while (cur !== targets[r] && guard++ < 30) {
        if (cur > targets[r]) await clickSelector(cdp, "#downBtn", "negative down");
        else await clickSelector(cdp, "#upBtn", "negative up");
        cur = await readFloor();
      }
      if (quizCorrect[r] !== null) {
        await sleep(200);
        await clickSelector(cdp, `#feedback [data-q="${quizCorrect[r]}"]`, "negative quiz");
        await sleep(200);
      }
      const rc = await finishRound(lv, "negative", r, `电梯 ${starts[r]} → ${targets[r]}` +
        (quizCorrect[r] !== null ? `，答对第 ${quizCorrect[r]+1} 题` : ""));
      if (r === 1) lv.screenshots.push(await shot(cdp, "proto-01-r2-done.png"));
      const { after } = await pressMain(lv, "negative", r);
      if (r === 4) {
        lv.completionShown = after;
        lv.completionTitle = await evaluate(cdp, `document.querySelector('.completion h2')?.textContent`);
        lv.completionKicker = await evaluate(cdp, `document.querySelector('.comp-kicker')?.textContent`);
        lv.screenshots.push(await shot(cdp, "proto-01-complete.png"));
        if (!after) addIssue({file:"互动原型", type:"完成弹层缺失", where:"negative 第5轮"});
      }
    }
    await BACK_HOME();
  }

  /* ---- 实验 02 分数 ---- */
  {
    const lv = await beginLevel("fraction", 1);
    const dens = [4, 4, 6, 8, 3];
    const nums = [1, 3, 3, 4, 2];
    await snapMetrics("02 进入");
    lv.screenshots = [await shot(cdp, "proto-02-start.png")];
    for (let r = 0; r < 5; r++) {
      // 调整份数到目标
      let cuts = Number(await evaluate(cdp, `document.querySelector('#cutNum')?.textContent`));
      let guard = 0;
      while (cuts !== dens[r] && guard++ < 20) {
        if (cuts < dens[r]) await clickSelector(cdp, "#cutPlus", "fraction plus");
        else await clickSelector(cdp, "#cutMinus", "fraction minus");
        cuts = Number(await evaluate(cdp, `document.querySelector('#cutNum')?.textContent`));
      }
      // 点选拿走 num 块
      for (let i = 0; i < nums[r]; i++) await clickSelector(cdp, `.piece[data-i="${i}"]`, "fraction piece " + i);
      const rec = await finishRound(lv, "fraction", r, `切 ${dens[r]} 份、拿 ${nums[r]} 份`);
      if (r === 2) lv.screenshots.push(await shot(cdp, "proto-02-r3-done.png"));
      // 两次主按钮：第一次确认，第二次进入下一轮/完成
      await pressMain(lv, "fraction", r);
      const { after } = await pressMain(lv, "fraction", r);
      if (r === 4) {
        lv.completionShown = after;
        lv.completionTitle = await evaluate(cdp, `document.querySelector('.completion h2')?.textContent`);
        lv.completionKicker = await evaluate(cdp, `document.querySelector('.comp-kicker')?.textContent`);
        lv.screenshots.push(await shot(cdp, "proto-02-complete.png"));
        if (!after) addIssue({file:"互动原型", type:"完成弹层缺失", where:"fraction 第5轮"});
      }
    }
    await BACK_HOME();
  }

  /* ---- 实验 03 乘方 ---- */
  {
    const lv = await beginLevel("power", 2);
    await snapMetrics("03 进入");
    lv.initialRound1 = {
      nVal: await evaluate(cdp, `document.querySelector('#nVal')?.textContent`),
      rangeValue: await evaluate(cdp, `document.querySelector('#nRange')?.value`),
      mainDisabled: await mainDisabled(),
      feedback: await feedback()
    };
    lv.screenshots = [await shot(cdp, "proto-03-start.png")];
    // 第1轮：play，目标 3（用 +/- 真实交互）
    {
      let n = Number(await evaluate(cdp, `document.querySelector('#nVal')?.textContent`));
      let guard = 0;
      while (n > 0 && guard++ < 20) { await clickSelector(cdp, "#nMinus", "power minus"); n = Number(await evaluate(cdp, `document.querySelector('#nVal')?.textContent`)); }
      guard = 0;
      while (n < 3 && guard++ < 20) { await clickSelector(cdp, "#nPlus", "power plus"); n = Number(await evaluate(cdp, `document.querySelector('#nVal')?.textContent`)); }
      const rec = await finishRound(lv, "power", 0, `滑块折到 3 次（当前 ${n}）`);
      if (n !== 3) { rec.ok = false; rec.problems.push("未能调到 3 次"); }
      await pressMain(lv, "power", 0);
    }
    // 第2-4轮：predict，选正确项后继续
    const predictCorrect = { 1: 1, 2: 1, 3: 1 };
    for (let r = 1; r < 4; r++) {
      await clickSelector(cdp, `[data-opt="${predictCorrect[r]}"]`, "power predict opt");
      // 选后渲染为 verify 阶段
      await sleep(350);
      const rec = await finishRound(lv, "power", r, `预测题选第 ${predictCorrect[r]+1} 项，进入验证`);
      if (r === 1) lv.screenshots.push(await shot(cdp, "proto-03-r2-verify.png"));
      await pressMain(lv, "power", r);
    }
    // 第5轮：concept
    {
      await clickSelector(cdp, `[data-pc="1"]`, "power concept opt");
      await sleep(300);
      await finishRound(lv, "power", 4, "翻倍对比题选“每次翻倍”");
      const { after } = await pressMain(lv, "power", 4);
      lv.completionShown = after;
      lv.completionTitle = await evaluate(cdp, `document.querySelector('.completion h2')?.textContent`);
      lv.completionKicker = await evaluate(cdp, `document.querySelector('.comp-kicker')?.textContent`);
      lv.screenshots.push(await shot(cdp, "proto-03-complete.png"));
      if (!after) addIssue({file:"互动原型", type:"完成弹层缺失", where:"power 第5轮"});
    }
    await BACK_HOME();
  }

  /* ---- 实验 04 函数 ---- */
  {
    const lv = await beginLevel("function", 3);
    const correct = [1, 0, 2, 0, 0];
    await snapMetrics("04 进入");
    lv.screenshots = [await shot(cdp, "proto-04-start.png")];
    for (let r = 0; r < 5; r++) {
      // 投 2，再改成 3，投 3
      await clickSelector(cdp, "#feedBtn", "function feed 1");
      await clickSelector(cdp, "#inPlus", "function input +1");
      await clickSelector(cdp, "#feedBtn", "function feed 2");
      await clickSelector(cdp, `[data-guess="${correct[r]}"]`, "function guess");
      await sleep(300);
      const rec = await finishRound(lv, "function", r, `试了 2、3 两个输入，选中正确规则（第 ${correct[r]+1} 项）`);
      if (r === 1) lv.screenshots.push(await shot(cdp, "proto-04-r2-solved.png"));
      const { after } = await pressMain(lv, "function", r);
      if (r === 4) {
        lv.completionShown = after;
        lv.completionTitle = await evaluate(cdp, `document.querySelector('.completion h2')?.textContent`);
        lv.completionKicker = await evaluate(cdp, `document.querySelector('.comp-kicker')?.textContent`);
        lv.screenshots.push(await shot(cdp, "proto-04-complete.png"));
        if (!after) addIssue({file:"互动原型", type:"完成弹层缺失", where:"function 第5轮"});
      }
    }
    await BACK_HOME();
  }

  /* ---- 实验 05 斜率 ---- */
  {
    const lv = await beginLevel("slope", 4);
    const missions = [
      {type:"build", tx:2, ty:4},
      {type:"build", tx:3, ty:3},
      {type:"compare", correct:1},
      {type:"build", tx:2, ty:1},
      {type:"compare", correct:1}
    ];
    await snapMetrics("05 进入");
    lv.screenshots = [await shot(cdp, "proto-05-start.png")];
    for (let r = 0; r < 5; r++) {
      const mm = missions[r];
      if (mm.type === "build") {
        // 真实点击 SVG 网格点（与 moveFromEvent 同一换算）
        const pt = await evaluate(cdp, `(() => {
          const svg = document.querySelector('#slopeSvg');
          if(!svg) return null;
          const r = svg.getBoundingClientRect();
          const X = gx => 34 + gx*42, Y = gy => 212 - gy*30;
          return {x: r.left + (${mm.tx} === 0 ? 34 : X(${mm.tx})) / 320 * r.width,
                  y: r.top + Y(${mm.ty}) / 250 * r.height};
        })()`);
        if (!pt) throw new Error("slope svg missing");
        await clickAt(cdp, pt.x, pt.y);
        await sleep(250);
        const got = await evaluate(cdp, `({rise:+document.querySelector('#riseVal')?.textContent, run:+document.querySelector('#runVal')?.textContent})`);
        const rec = await finishRound(lv, "slope", r, `拖动滑梯到 前进${mm.tx}/上升${mm.ty}（实测 ${got.run}/${got.rise}）`);
        if (got.run !== mm.tx || got.rise !== mm.ty) { rec.ok = false; rec.problems.push("滑梯未落到目标格"); }
      } else {
        await clickSelector(cdp, `[data-cmp="${mm.correct}"]`, "slope compare");
        await sleep(300);
        await finishRound(lv, "slope", r, `对比题选第 ${mm.correct+1} 项`);
      }
      if (r === 1) lv.screenshots.push(await shot(cdp, "proto-05-r2-done.png"));
      const { after } = await pressMain(lv, "slope", r);
      if (r === 4) {
        lv.completionShown = after;
        lv.completionTitle = await evaluate(cdp, `document.querySelector('.completion h2')?.textContent`);
        lv.completionKicker = await evaluate(cdp, `document.querySelector('.comp-kicker')?.textContent`);
        lv.screenshots.push(await shot(cdp, "proto-05-complete.png"));
        if (!after) addIssue({file:"互动原型", type:"完成弹层缺失", where:"slope 第5轮"});
      }
    }
    await BACK_HOME();
  }

  /* ---- 实验 06 面积 ---- */
  {
    const lv = await beginLevel("area", 5);
    await snapMetrics("06 进入");
    lv.screenshots = [await shot(cdp, "proto-06-start.png")];
    // 第1轮：切 8 片
    {
      const v = await setRange(cdp, "#areaRange", 8, "area n8");
      const rec = await finishRound(lv, "area", 0, `切片调到 ${v}`);
      if (v !== 8) { rec.ok = false; rec.problems.push("未到 8 片"); }
      await pressMain(lv, "area", 0);
    }
    // 第2轮：误差 < 0.5 —— 自适应上调直到主按钮可用
    {
      let chosen = null;
      for (let n = 20; n <= 40; n++) {
        await setRange(cdp, "#areaRange", n, "area err " + n);
        const dis = await mainDisabled();
        if (!dis) { chosen = n; break; }
      }
      await finishRound(lv, "area", 1, `切到 ${chosen} 片使误差<0.5`);
      await pressMain(lv, "area", 1);
    }
    // 第3轮：切 40 片
    {
      const v = await setRange(cdp, "#areaRange", 40, "area n40");
      const rec = await finishRound(lv, "area", 2, `切片调到 ${v}`);
      if (v !== 40) { rec.ok = false; rec.problems.push("未到 40 片"); }
      lv.screenshots.push(await shot(cdp, "proto-06-r3-n40.png"));
      await pressMain(lv, "area", 2);
    }
    // 第4轮：概念
    {
      await clickSelector(cdp, `[data-con="1"]`, "area concept 1");
      await sleep(300);
      await finishRound(lv, "area", 3, "无限薄概念题选“无限接近真实面积”");
      await pressMain(lv, "area", 3);
    }
    // 第5轮：概念
    {
      await clickSelector(cdp, `[data-con="1"]`, "area concept 2");
      await sleep(300);
      await finishRound(lv, "area", 4, "不规则形状概念题选“切细来估”");
      const { after } = await pressMain(lv, "area", 4);
      lv.completionShown = after;
      lv.completionTitle = await evaluate(cdp, `document.querySelector('.completion h2')?.textContent`);
      lv.completionKicker = await evaluate(cdp, `document.querySelector('.comp-kicker')?.textContent`);
      lv.screenshots.push(await shot(cdp, "proto-06-complete.png"));
      if (!after) addIssue({file:"互动原型", type:"完成弹层缺失", where:"area 第5轮"});
    }
    await BACK_HOME();
  }

  // 首页进度（完成 6 个后）
  await sleep(500);
  report.prototype.home.afterScreenshots = [];
  report.prototype.home.afterScreenshots.push(await shot(cdp, "proto-home-after.png"));
  report.prototype.home.afterDoneStations = await evaluate(cdp, `document.querySelectorAll('.station.done').length`);
  report.prototype.home.afterProgressLabel = await evaluate(cdp, `document.querySelector('.progress-label')?.textContent`);
  report.prototype.home.storage = await evaluate(cdp, `localStorage.getItem('math-inventor-v1')`);
  const afterDone = report.prototype.home.afterDoneStations;
  if (afterDone !== 6) addIssue({file:"互动原型", type:"首页进度异常", detail:`完成 6 个实验后 station.done=${afterDone}`});

  // 持久化：刷新后检查
  await evaluate(cdp, `location.reload()`);
  await sleep(1500);
  report.prototype.persistence.doneStations = await evaluate(cdp, `document.querySelectorAll('.station.done').length`);
  report.prototype.persistence.progressLabel = await evaluate(cdp, `document.querySelector('.progress-label')?.textContent`);
  report.prototype.persistence.storage = await evaluate(cdp, `localStorage.getItem('math-inventor-v1')`);
  report.prototype.persistence.screenshots = [await shot(cdp, "proto-persist-reload.png")];
  report.prototype.persistence.metrics = await measure(cdp);
  if (report.prototype.persistence.doneStations !== 6) addIssue({file:"互动原型", type:"进度未持久化", detail:`刷新后 station.done=${report.prototype.persistence.doneStations}`});
  if (!report.prototype.persistence.storage || !JSON.parse(report.prototype.persistence.storage || "[]").length) addIssue({file:"互动原型", type:"localStorage 未写入", detail:String(report.prototype.persistence.storage)});

  // 最终错误汇总
  report.prototype.errors = collectErrors(cdp);
  if (report.prototype.errors.length) addIssue({file:"互动原型", type:"控制台报错/异常", detail:report.prototype.errors});

  await cdp.send("Target.closeTarget", { targetId: (await cdp.send("Target.getTargetInfo")).targetInfo.targetId });
  cdp.ws.close();
} catch (e) {
  report.fatal = { message: e.message, stack: e.stack };
  console.error("FATAL", e);
} finally {
  try { chrome.kill("SIGKILL"); } catch {}
}

report.meta.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
console.log("DONE");
console.log("issues:", report.issues.length);
for (const i of report.issues) console.log("-", i.file, i.type, i.where || "", typeof i.detail === "string" ? i.detail.slice(0,160) : JSON.stringify(i.detail).slice(0,160));
console.log("out:", OUT);
