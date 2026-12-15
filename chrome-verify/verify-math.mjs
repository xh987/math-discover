import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const OUT = "/Users/xh/Documents/data/trae_work/数学发明家/chrome-verify/verify-375";
const PORT = 9333;
const PROFILE = "/Users/xh/Documents/data/trae_work/数学发明家/chrome-verify/verify-profile";
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const FILES = {
  skeleton: "file:///Users/xh/Documents/data/trae_work/数学发明家/数学发明家-课程骨架.html",
  prototype: "file:///Users/xh/Documents/data/trae_work/数学发明家/数学发明家-互动原型.html"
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
  "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", d => { if (process.env.CHROME_LOG) process.stderr.write(d); });

async function httpJson(url, method = "GET") {
  for (let i = 0; i < 60; i++) {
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

async function clickSelector(cdp, selector, label) {
  const box = await evaluate(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({block: 'center', inline: 'center'});
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return {x: r.left + r.width/2, y: r.top + r.height/2, w: r.width, h: r.height,
            text: (el.textContent || '').trim().slice(0,40), disabled: !!el.disabled};
  })()`);
  if (!box) throw new Error(`[${label}] element not found/visible: ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", {
      type, x: box.x, y: box.y, button: "left", clickCount: 1
    });
  }
  await sleep(220);
  return box;
}

async function setRange(cdp, selector, value, label) {
  const box = await evaluate(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({block: 'center', inline: 'center'});
    const r = el.getBoundingClientRect();
    return {left: r.left, width: r.width, top: r.top, height: r.height,
            min: Number(el.min), max: Number(el.max)};
  })()`);
  if (!box) throw new Error(`[${label}] range not found: ${selector}`);
  const frac = (value - box.min) / (box.max - box.min);
  const x = box.left + Math.min(0.99, Math.max(0.01, frac)) * box.width;
  const y = box.top + box.height / 2;
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  await sleep(200);
  // 点击落点受滑块拇指宽度影响，用方向键微调到精确值（仍是真实交互）
  let cur = Number(await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)}).value`));
  for (let i = 0; i < 60 && cur !== value; i++) {
    const key = cur < value ? "ArrowRight" : "ArrowLeft";
    const vk = cur < value ? 39 : 37;
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(40);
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
    const all = document.querySelectorAll('body *');
    for (const el of all) {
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
      offenders: offenders.slice(0, 30),
      offendersOutsideScroller: offenders.filter(o => !o.inScroller).slice(0, 30),
      internalScrollers: scrollers
    };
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
  // 先挂监听再导航，确保捕获首屏脚本的 console/异常
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 50; i++) {
    const ready = await evaluate(cdp, `document.readyState`).catch(() => "loading");
    if (ready === "complete") break;
    await sleep(100);
  }
  await sleep(1000);
  return { cdp, targetId: t.id };
}

const report = { files: {}, levels: {}, issues: [] };

try {
  // ---------- 1. skeleton ----------
  {
    const { cdp } = await newPage(FILES.skeleton);
    await sleep(600);
    report.files.skeleton = {
      metrics: await measure(cdp),
      errors: collectErrors(cdp),
      screenshots: []
    };
    report.files.skeleton.screenshots.push(await shot(cdp, "skeleton-viewport.png"));
    report.files.skeleton.screenshots.push(await shot(cdp, "skeleton-full.png", true));
    await evaluate(cdp, `window.scrollTo({top: document.documentElement.scrollHeight * 0.55, behavior:'instant'})`);
    await sleep(500);
    report.files.skeleton.screenshots.push(await shot(cdp, "skeleton-mid.png"));
    await evaluate(cdp, `window.scrollTo({top: document.documentElement.scrollHeight, behavior:'instant'})`);
    await sleep(500);
    report.files.skeleton.screenshots.push(await shot(cdp, "skeleton-bottom.png"));
    await evaluate(cdp, `window.scrollTo({top: document.querySelector('#map').offsetTop, behavior:'instant'})`);
    await sleep(500);
    report.files.skeleton.mapScrollY = await evaluate(cdp, `Math.round(window.scrollY)`);
    report.files.skeleton.screenshots.push(await shot(cdp, "skeleton-map-table.png"));
    report.files.skeleton.afterScrollMetrics = await measure(cdp);
    report.files.skeleton.errors = collectErrors(cdp);
    await cdp.send("Target.closeTarget", { targetId: (await cdp.send("Target.getTargetInfo")).targetInfo.targetId });
    cdp.ws.close();
  }

  // ---------- 2. prototype: home ----------
  const { cdp, targetId } = await newPage(FILES.prototype);
  await sleep(700);
  const steps = [];
  const mark = (name, extra = {}) => steps.push({ name, ...extra });
  report.levels.metrics = [];
  const snap = async label => {
    const m = await measure(cdp);
    report.levels.metrics.push({
      label, viewportWidth: m.viewportWidth, docScrollWidth: m.docScrollWidth,
      docOverflow: m.docOverflow, outsideScroller: m.offendersOutsideScroller.length,
      offendersOutsideScroller: m.offendersOutsideScroller, internalScrollers: m.internalScrollers
    });
  };

  report.files.prototype = { screenshots: [], errors: [] };
  report.files.prototype.screenshots.push(await shot(cdp, "proto-home.png"));
  report.files.prototype.homeMetrics = await measure(cdp);
  mark("home loaded", { stations: await evaluate(cdp, `document.querySelectorAll('.station').length`) });

  async function backHome(tag) {
    const overlay = await evaluate(cdp, `!!document.querySelector('#overlay')`);
    if (overlay) {
      const homeBtn = await evaluate(cdp, `!!document.querySelector('#compHome')`);
      if (homeBtn) await clickSelector(cdp, "#compHome", tag + " close modal to home");
      else await evaluate(cdp, `document.querySelector('#modalRoot').innerHTML=''`);
      await sleep(500);
    }
    if (!(await evaluate(cdp, `!!document.querySelector('.home')`))) {
      await evaluate(cdp, `location.reload()`);
      await sleep(1200);
    }
  }

  // ================= LEVEL 01 negative =================
  {
    await clickSelector(cdp, '.station[data-id="negative"]', "open negative");
    await sleep(400);
    report.files.prototype.screenshots.push(await shot(cdp, "level01-start.png"));
    mark("01 opened", { title: await evaluate(cdp, `document.querySelector('.mission h2')?.textContent`) });
    await snap("01 零下电梯");

    let floors = [];
    for (let i = 0; i < 4; i++) {
      await clickSelector(cdp, "#downBtn", "negative down " + (i + 1));
      floors.push(await evaluate(cdp, `document.querySelector('#floorRead').textContent`));
    }
    report.files.prototype.screenshots.push(await shot(cdp, "level01-round1-arrived.png"));
    mark("01 round1 moved to -2", { floors });
    await clickSelector(cdp, "#mainBtn", "negative round1 continue");
    await sleep(400);

    floors = [];
    for (let i = 0; i < 3; i++) {
      await clickSelector(cdp, "#upBtn", "negative up " + (i + 1));
      floors.push(await evaluate(cdp, `document.querySelector('#floorRead').textContent`));
    }
    mark("01 round2 moved to 1F", { floors });
    await clickSelector(cdp, "#mainBtn", "negative round2 continue");
    await sleep(400);

    floors = [];
    for (let i = 0; i < 4; i++) {
      await clickSelector(cdp, "#downBtn", "negative down " + (i + 1));
      floors.push(await evaluate(cdp, `document.querySelector('#floorRead').textContent`));
    }
    const quizShown = await evaluate(cdp, `!!document.querySelector('[data-q]')`);
    report.files.prototype.screenshots.push(await shot(cdp, "level01-quiz.png"));
    mark("01 round3 quiz shown", { floors, quizShown });
    await clickSelector(cdp, '[data-q="4"]', "negative quiz answer 4");
    const afterQuiz = await evaluate(cdp, `({feedback: document.querySelector('#feedback')?.innerText, btn: document.querySelector('#mainBtn')?.textContent, disabled: document.querySelector('#mainBtn')?.disabled})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level01-quiz-correct.png"));
    mark("01 quiz answered", afterQuiz);
    await clickSelector(cdp, "#mainBtn", "negative complete");
    await sleep(600);
    const modal = await evaluate(cdp, `({open: !!document.querySelector('#overlay'), text: document.querySelector('.completion')?.innerText.slice(0,200)})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level01-complete.png"));
    mark("01 completed", modal);
    await backHome("negative");
  }

  // ================= LEVEL 02 fraction =================
  {
    await clickSelector(cdp, '.station[data-id="fraction"]', "open fraction");
    await sleep(400);
    report.files.prototype.screenshots.push(await shot(cdp, "level02-start.png"));
    mark("02 opened", { title: await evaluate(cdp, `document.querySelector('.mission h2')?.textContent`) });
    await snap("02 公平切分");

    await clickSelector(cdp, "#cutPlus", "fraction +1");
    await clickSelector(cdp, "#cutPlus", "fraction +2");
    await clickSelector(cdp, '.piece[data-i="0"]', "fraction take piece 1");
    const r1 = await evaluate(cdp, `({cuts: document.querySelector('#cutNum')?.textContent, selected: document.querySelector('#selNum')?.textContent, btnDisabled: document.querySelector('#mainBtn')?.disabled})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level02-round1-selected.png"));
    mark("02 round1 selected", r1);
    await clickSelector(cdp, "#mainBtn", "fraction round1 submit");
    const d1 = await evaluate(cdp, `({feedback: document.querySelector('#feedback')?.innerText, btn: document.querySelector('#mainBtn')?.textContent})`);
    mark("02 round1 solved", d1);
    await clickSelector(cdp, "#mainBtn", "fraction round1 next");
    await sleep(400);

    await clickSelector(cdp, "#cutPlus", "fraction +1");
    await clickSelector(cdp, "#cutPlus", "fraction +2");
    for (const i of [0, 1, 2]) await clickSelector(cdp, `.piece[data-i="${i}"]`, "fraction take " + i);
    const r2 = await evaluate(cdp, `({cuts: document.querySelector('#cutNum')?.textContent, selected: document.querySelector('#selNum')?.textContent, title: document.querySelector('.mission h2')?.textContent})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level02-round2-selected.png"));
    mark("02 round2 selected", r2);
    await clickSelector(cdp, "#mainBtn", "fraction round2 submit");
    const d2 = await evaluate(cdp, `({feedback: document.querySelector('#feedback')?.innerText, btn: document.querySelector('#mainBtn')?.textContent})`);
    mark("02 round2 solved", d2);
    await clickSelector(cdp, "#mainBtn", "fraction round2 next");
    await sleep(400);

    for (let i = 0; i < 4; i++) await clickSelector(cdp, "#cutPlus", "fraction +" + (i + 1));
    for (const i of [0, 1, 2]) await clickSelector(cdp, `.piece[data-i="${i}"]`, "fraction take " + i);
    const r3 = await evaluate(cdp, `({cuts: document.querySelector('#cutNum')?.textContent, selected: document.querySelector('#selNum')?.textContent, title: document.querySelector('.mission h2')?.textContent})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level02-round3-selected.png"));
    mark("02 round3 selected", r3);
    await clickSelector(cdp, "#mainBtn", "fraction round3 submit");
    await sleep(400);
    const done = await evaluate(cdp, `({feedback: document.querySelector('#feedback')?.innerText, btn: document.querySelector('#mainBtn')?.textContent})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level02-done.png"));
    mark("02 solved", done);
    await clickSelector(cdp, "#mainBtn", "fraction finish");
    await sleep(600);
    const modal2 = await evaluate(cdp, `({open: !!document.querySelector('#overlay'), text: document.querySelector('.completion')?.innerText.slice(0,120)})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level02-complete.png"));
    mark("02 completed", modal2);
    await backHome("fraction");
  }

  // ================= LEVEL 06 area =================
  {
    await clickSelector(cdp, '.station[data-id="area"]', "open area");
    await sleep(400);
    report.files.prototype.screenshots.push(await shot(cdp, "level06-start.png"));
    mark("06 opened", { title: await evaluate(cdp, `document.querySelector('.mission h2')?.textContent`) });
    await snap("06 切片面积");

    const v1 = await setRange(cdp, "#areaRange", 8, "area round1 slider");
    const s1 = await evaluate(cdp, `({n: document.querySelector('#sliceN')?.textContent, est: document.querySelector('#estVal')?.textContent, err: document.querySelector('#errVal')?.textContent, btnDisabled: document.querySelector('#mainBtn')?.disabled})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level06-round1-8slices.png"));
    mark("06 round1 8 slices", { sliderValue: v1, ...s1 });
    await clickSelector(cdp, "#mainBtn", "area round1 continue");
    await sleep(400);

    const v2 = await setRange(cdp, "#areaRange", 40, "area round2 slider");
    const s2 = await evaluate(cdp, `({n: document.querySelector('#sliceN')?.textContent, est: document.querySelector('#estVal')?.textContent, err: document.querySelector('#errVal')?.textContent, btnDisabled: document.querySelector('#mainBtn')?.disabled})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level06-round2-40slices.png"));
    mark("06 round2 40 slices", { sliderValue: v2, ...s2 });
    await clickSelector(cdp, "#mainBtn", "area round2 continue");
    await sleep(400);

    const concept = await evaluate(cdp, `({options: document.querySelectorAll('[data-con]').length, text: document.querySelector('.concept-box')?.innerText})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level06-round3-concept.png"));
    mark("06 round3 concept shown", concept);
    await clickSelector(cdp, '[data-con="1"]', "area concept correct");
    const s3 = await evaluate(cdp, `({feedback: document.querySelector('#feedback')?.innerText, btn: document.querySelector('#mainBtn')?.textContent, disabled: document.querySelector('#mainBtn')?.disabled})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level06-round3-answered.png"));
    mark("06 concept answered", s3);
    await clickSelector(cdp, "#mainBtn", "area finish");
    await sleep(600);
    const modal3 = await evaluate(cdp, `({open: !!document.querySelector('#overlay'), text: document.querySelector('.completion')?.innerText.slice(0,120), progress: document.querySelector('.progress-label')?.textContent})`);
    report.files.prototype.screenshots.push(await shot(cdp, "level06-complete.png"));
    mark("06 completed", modal3);
    await backHome("area");
    report.files.prototype.screenshots.push(await shot(cdp, "proto-home-after.png"));
  }

  report.levels.interactions = steps;
  report.files.prototype.errors = collectErrors(cdp);
  report.files.prototype.finalMetrics = await measure(cdp);

  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await cdp.send("Target.closeTarget", { targetId });
  cdp.ws.close();
} catch (e) {
  report.issues.push("VERIFY SCRIPT ERROR: " + e.message);
  try { fs.writeFileSync(path.join(OUT, "report-error.json"), JSON.stringify(report, null, 2)); } catch {}
  console.error(e);
  process.exitCode = 1;
} finally {
  await sleep(300);
  chrome.kill("SIGKILL");
}
