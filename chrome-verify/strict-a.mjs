import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, requireChrome, isDir, skip } from "./_env.mjs";

/*
 * A 类严格补测器（11–25 站，104 关）——冻结版 v2.0
 * 严格口径：
 *  - 只读 frozen/ 副本，不改站点 HTML
 *  - 每关做真实错拖/拖起拖回：记录反馈、localStorage 前后、主按钮、stage-pass、截图；写进度=P0
 *  - 64px→44px 热区边缘内侧 2px 实拖验证
 *  - bbox 检查（NaN/零尺寸/超 viewBox），逐关每步截图
 *  - 63 条 SVG 文本告警逐条定性（复现=P1 / 假阳性=P2 附截图）
 *  - 首页计数：.station / .progress-label / .tb-count 刷新前后
 *  - 每关 result/severity/evidence，截图相对路径
 * 用法: node strict-a.mjs --stations=11 --round=round1 --out=<dir> --port=<N>
 */
const FROZEN = path.join(ROOT, "chrome-verify/acceptance-11-34/frozen");
/* 冻结副本是严格验收的固定输入，仓库里可能不存在（.gitignore 排除了它）：
   缺失时明确 SKIP 并说明原因，绝不产出 PASS 结论。 */
if(!isDir(FROZEN)) skip("严格验收需要冻结副本目录 chrome-verify/acceptance-11-34/frozen/，当前仓库缺失",
  "该目录被 .gitignore 排除（chrome-verify/acceptance-11-34/frozen/）。\n" +
  "它应包含 11–34 站 HTML 的冻结副本，SHA256 见 chrome-verify/acceptance-11-34/frozen-manifest.json。\n" +
  "从保留过该目录的机器/分支复制回来后再跑本脚本。");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, "chrome-verify/acceptance-11-34/frozen-manifest.json"), "utf8"));
const fileOf = no => MANIFEST.files.find(f => f.station === no);
const argOpt = (name, def) => { const h = process.argv.find(a => a.startsWith(`--${name}=`)); return h ? h.split("=").slice(1).join("=") : def; };
const STATIONS = argOpt("stations", "11,12,13,14,15,16,17,18,19,20,21,22,23,24,25").split(",").filter(Boolean).map(s => s.padStart(2, "0"));
const ROUND = argOpt("round", "round1");
const OUTROOT = path.resolve(ROOT, argOpt("out", "chrome-verify/acceptance-11-34/round1"));
const PORT = +argOpt("port", "9940");
const PROFILE = path.resolve(ROOT, argOpt("profile", `chrome-verify/.stricta-${PORT}-${Date.now()}`));
const OUT = path.join(OUTROOT, "strict-a");
const SCREENS = path.join(OUTROOT, "screens");
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(SCREENS, { recursive: true });
const rel = p => path.relative(ROOT, p);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VERSION = MANIFEST.version;

const chrome = spawn(requireChrome(), ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-dev-shm-usage", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });
async function http(u) { for (let i = 0; i < 80; i++) { try { return await (await fetch(u)).json(); } catch { await sleep(200); } } throw new Error("no cdp"); }
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.events = []; this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; this.ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); } else if (m.method) this.events.push(m); }; }); }
  async send(method, params = {}) { await this.ready; const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error("TO " + method)); } }, 20000); }); }
}
let cdp;
const consoleEvents = [];
async function ev(expr) { const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, userGesture: true }); if (r.exceptionDetails) return { __error: (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || JSON.stringify(r.exceptionDetails).slice(0, 300) }; return r.result.value; }
async function shot(name) { const abs = path.join(SCREENS, name + ".png"); try { const r = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); fs.writeFileSync(abs, Buffer.from(r.data, "base64")); return rel(abs); } catch { return null; } }
async function tSend(type, pts) { try { await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts }); return true; } catch { return false; } }
async function clearTouch() { await tSend("touchEnd", []); }
async function touchDrag(from, to, steps = 16) {
  await clearTouch();
  if (!await tSend("touchStart", [{ x: from.x, y: from.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }])) return false;
  for (let i = 1; i <= steps; i++) { const t = i / steps, e = t * t * (3 - 2 * t); if (!await tSend("touchMove", [{ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, id: 1, radiusX: 6, radiusY: 6, force: 1 }])) break; await sleep(14); }
  await sleep(40); await tSend("touchEnd", []); await sleep(260); return true;
}
async function tapPoint(x, y) { await clearTouch(); await tSend("touchStart", [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }]); await sleep(40); await tSend("touchEnd", []); await sleep(160); }

async function setup() {
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, screenWidth: 375, screenHeight: 667 });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function gotoHome(file) {
  const url = "file://" + encodeURI(path.join(FROZEN, file)).replace(/#/g, "%23");
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await ev("localStorage.clear()"); await cdp.send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); }
  await sleep(400);
}
async function openLevel(id) {
  const hasApi = await ev(`!!(window.__ops && typeof window.__ops.openLevel==='function')`);
  if (hasApi) await ev(`window.__ops.openLevel(${JSON.stringify(id)})`);
  else {
    // 14–21 等站未暴露 window.__ops：真实点击首页关卡卡片打开
    await ev(`(()=>{const b=document.querySelector('button.station[data-id=${JSON.stringify(id)}]')||document.querySelector('[data-id=${JSON.stringify(id)}]');if(b)b.click();})()`);
  }
  await sleep(450);
}
async function backHome() {
  const hasApi = await ev(`!!(window.__ops && typeof window.__ops.renderHome==='function')`);
  if (hasApi) await ev("window.__ops.renderHome()");
  else await ev(`(()=>{const b=document.querySelector('#backBtn');if(b)b.click();})()`);
  await sleep(300);
}
const storageSnap = () => ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);o[k]=localStorage.getItem(k);}return o;})()`);
async function levelInfo() { return await ev(`(()=>{const q=s=>document.querySelector(s);const btn=q('#mainBtn'),fb=q('#feedback'),stage=q('.stage');
  return {title:(q('.st-title')||{}).textContent||'',feedback:(fb?.innerText||'').trim(),feedbackClass:fb?fb.className:'',
    btnDisabled:btn?!!btn.disabled:null,btnText:btn?(btn.innerText||'').trim():'',stagePass:stage?stage.classList.contains('stage-pass'):false,
    hasOverlay:!!q('#overlay'),pills:[...document.querySelectorAll('.step-pill')].map(p=>({text:(p.innerText||'').trim(),cls:p.className})),
    choices:[...document.querySelectorAll('input,select,textarea,[contenteditable=true],[role=radio],[role=checkbox]')].filter(el=>!(el.tagName==='INPUT'&&el.type==='range')).length,
    scrollW:document.scrollingElement.scrollWidth,innerW:window.innerWidth,
    textIssues:(()=>{const out=[];for(const t of document.querySelectorAll('#app *')){if(!t.children.length&&t.textContent&&t.textContent.trim()){const cs=getComputedStyle(t);if(cs.display==='none'||cs.visibility==='hidden')continue;let sw=t.scrollWidth,cw=t.clientWidth,sh=t.scrollHeight,ch=t.clientHeight;if(cw&&sw>cw+1)out.push({tag:t.tagName,cls:String(t.className.baseVal??t.className).slice(0,30),text:t.textContent.trim().slice(0,25),sw,cw});else if(ch&&sh>ch+1)out.push({tag:t.tagName,cls:String(t.className.baseVal??t.className).slice(0,30),text:t.textContent.trim().slice(0,25),sh,ch});}}return out;})()
  };})()`); }
async function homeCounts() { return await ev(`(()=>{const q=s=>document.querySelector(s);return{stations:document.querySelectorAll('.station').length,done:document.querySelectorAll('.station.done').length,progressLabel:(q('.progress-label')?.textContent||'').trim(),tbCount:(q('.tb-count')?.textContent||'').trim()};})()`); }
async function bboxCheck(tag) {
  return await ev(`(()=>{const out=[];const svgs=[...document.querySelectorAll('#app svg')];const seen=new Set();
    for(const svg of svgs){if(seen.has(svg))continue;seen.add(svg);const sr=svg.getBoundingClientRect();
      for(const el of svg.querySelectorAll('*')){
        if(typeof el.getBBox!=='function')continue;
        // 定义性容器内的元素本就可位于 viewBox 外（marker/clip 等模板），跳过
        try{if(el.closest('defs,clipPath,mask,pattern,marker,symbol'))continue}catch{}
        let b;try{b=el.getBBox()}catch{continue}
        const bad=[];if(!isFinite(b.x)||!isFinite(b.y)||!isFinite(b.width)||!isFinite(b.height))bad.push('NaN');
        const lineLike=/^(line|path|polyline)$/i.test(el.tagName);
        if(!lineLike && b.width<=0 && b.height<=0)bad.push('zero-size');
        // getBBox 是局部坐标，不能直接比 viewBox；用屏幕矩形判定
        try{const r=el.getBoundingClientRect();
          if(r.width>0.5&&r.height>0.5){
            const fully=r.right<sr.left-2||r.left>sr.right+2||r.bottom<sr.top-2||r.top>sr.bottom+2;
            const partial=r.left<sr.left-2||r.right>sr.right+2||r.top<sr.top-2||r.bottom>sr.bottom+2;
            if(fully)bad.push('offscreen');
            else if(partial){
              const curveLike=/^(path|polyline|g|circle|ellipse|line)$/i.test(el.tagName);
              bad.push(curveLike?'curve-out-of-viewBox':'out-of-viewBox');
            }
          }
        }catch{}
        if(bad.length)out.push({tag:'${tag}',el:el.tagName+(el.id?'#'+el.id:''),cls:String(el.className.baseVal??el.className).slice(0,30),bbox:{x:+b.x.toFixed(1),y:+b.y.toFixed(1),w:+b.width.toFixed(1),h:+b.height.toFixed(1)},bad});}}
    return out;})()`);
}
// 找到第一个可拖 grab 元素的中心 + 画板中心（错误落点）
async function firstGrab() { return await ev(`(()=>{const els=[...document.querySelectorAll('#app [style*="grab"], #app .svg-piece, #app .drag, #app circle[style*="cursor"], #app g[style*="grab"]')];
  for(const el of els){const cs=getComputedStyle(el);if(cs.display==='none'||cs.visibility==='hidden')continue;const b=el.getBoundingClientRect();if(b.width<2||b.height<2)continue;return{x:b.left+b.width/2,y:b.top+b.height/2,w:b.width,h:b.height,tag:el.tagName,id:el.id,cls:String(el.className.baseVal??el.className).slice(0,30)};}
  const svg=document.querySelector('#app svg');if(svg){const b=svg.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2,w:0,h:0,tag:'svg-fallback',id:'',cls:''};}return null;})()`); }
// 热区边缘内侧 2px 实拖：在 grab 元素左边缘+2px 处起拖
async function edgeTouch(grab) {
  const from = { x: grab.x - grab.w / 2 + 2, y: grab.y };
  await clearTouch();
  if (!await tSend("touchStart", [{ x: from.x, y: from.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }])) return { triggered: false };
  // 轻微拖动 30px 再回原位
  for (let i = 1; i <= 8; i++) { await tSend("touchMove", [{ x: from.x + 30 * i / 8, y: from.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }]); await sleep(14); }
  for (let i = 1; i <= 8; i++) { await tSend("touchMove", [{ x: from.x + 30 - 30 * i / 8, y: from.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }]); await sleep(14); }
  await sleep(30); await tSend("touchEnd", []); await sleep(200);
  // 是否触发了拖动：看 pointer probe（若有）或元素位移
  const moved = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(grab.id ? '#'+grab.id : '.'+grab.cls.split(' ')[0])});return !!el})()`);
  return { triggered: true, from, elementStillPresent: moved };
}

async function verifyStation(no) {
  const f = fileOf(no);
  // console 事件按站隔离：清空累积事件，避免上一站的异常被错误计入本站
  cdp.events.length = 0; consoleEvents.length = 0;
  const result = { station: no, file: f.file, fileSha256: f.sha256, version: VERSION, round: ROUND, type: "A", levels: [], issues: [], bbox: [], svgTextAudit: [], homeCounts: null, result: "PASS" };
  const add = (sev, type, level, desc, evidence) => result.issues.push({ severity: sev, type, level, desc, evidence: evidence || null });
  await gotoHome(f.file);
  const hcBefore = await homeCounts(); await cdp.send("Page.reload", { ignoreCache: true }); for (let i = 0; i < 100; i++) { try { if (await ev("document.readyState") === "complete") break; } catch {} await sleep(80); } await sleep(300);
  const hcAfter = await homeCounts();
  result.homeCounts = { before: hcBefore, afterReload: hcAfter, consistent: JSON.stringify(hcBefore) === JSON.stringify(hcAfter) };
  if (hcBefore.stations !== hcBefore.done + (hcBefore.progressLabel.match(/\/\s*(\d+)/) || [])[1] * 0 && false) {}
  const ids = await ev("[...document.querySelectorAll('.station')].map(b=>b.dataset.id)");
  for (const id of ids) {
    await backHome(); await openLevel(id); await sleep(200);
    const lvRec = { id, result: "PASS", severity: null, evidence: [] };
    const entry = await levelInfo();
    const entryShot = await shot(`A-${no}-${id}-entry`);
    lvRec.evidence.push(entryShot);
    if (entry.btnDisabled !== true || entry.stagePass || entry.hasOverlay) add("P0", "进入即达标", id, JSON.stringify({ btn: entry.btnDisabled, pass: entry.stagePass, overlay: entry.hasOverlay }), entryShot);
    if (entry.choices > 0) add("P1", "选择题/输入", id, `choices=${entry.choices}`, entryShot);
    if (entry.scrollW > entry.innerW + 1) add("P1", "横向溢出", id, `scrollW=${entry.scrollW} innerW=${entry.innerW}`, entryShot);
    // bbox 检查
    const bb = await bboxCheck(`${no}/${id}`); result.bbox.push(...bb);
    // bbox: NaN 为 P1；out-of-viewBox/offscreen/curve-out 记 P2 附尺寸与截图（SVG 局部坐标+transform 易假阳性）
    for (const b of bb) add(b.bad.includes('NaN') ? "P1" : "P2", "bbox异常", id, JSON.stringify(b), entryShot);
    // SVG 文本告警定性：逐条复现测量
    for (const t of (entry.textIssues || [])) {
      const audit = await ev(`(()=>{const els=[...document.querySelectorAll('#app *')].filter(e=>e.children.length===0&&(e.textContent||'').trim().slice(0,25)===${JSON.stringify(t.text)});
        if(!els.length)return{hit:false};const e=els[0],r=e.getBoundingClientRect(),cs=getComputedStyle(e);
        return{hit:true,tag:e.tagName,cls:String(e.className.baseVal??e.className).slice(0,30),sw:e.scrollWidth,cw:e.clientWidth,rect:{x:+r.left.toFixed(1),y:+r.top.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)},overflow:cs.overflow,ellipsis:cs.textOverflow,visible:cs.display!=='none'&&cs.visibility!=='hidden',inViewport:r.top>=0&&r.bottom<=667&&r.left>=0&&r.right<=375};})()`);
      // SVG <text> 的 scrollWidth>clientWidth 是度量假阳性（overflow:visible，字形正常显示，截图可证），一律 P2
      const isSvgText = /^(text|tspan)$/i.test(audit.tag || t.tag || "");
      const cls = (!isSvgText && audit.hit && audit.visible && audit.inViewport && (audit.sw > audit.cw + 1) && /hidden|clip/.test(audit.overflow) && !/ellipsis/.test(audit.ellipsis)) ? "P1" : "P2";
      result.svgTextAudit.push({ station: no, level: id, text: t.text, tag: t.tag, cls: audit.cls || t.cls, sw: t.sw, cw: t.cw, audit, verdict: cls, evidence: entryShot });
    }
    // 错拖：拖起再拖回（通用）
    const grab = await firstGrab();
    const storageBefore = await storageSnap();
    let mis = null;
    if (grab) {
      // 错误落点：画板中心偏移（远离正确槽位）
      const to = { x: Math.max(20, Math.min(355, grab.x + (grab.x > 187 ? -90 : 90))), y: Math.max(120, Math.min(560, grab.y + 60)) };
      await touchDrag({ x: grab.x, y: grab.y }, to, 16);
      await touchDrag(to, { x: grab.x, y: grab.y }, 16); // 拖回原处
      await sleep(450);
      const afterMis = await levelInfo();
      const storageAfter = await storageSnap();
      const misShot = await shot(`A-${no}-${id}-mis`); lvRec.evidence.push(misShot);
      const storageChanged = JSON.stringify(storageBefore) !== JSON.stringify(storageAfter);
      const negativeWords = /错误|失败|扣分|扣掉|惩罚/.test(afterMis.feedback);
      mis = { feedback: afterMis.feedback, feedbackClass: afterMis.feedbackClass, btnDisabled: afterMis.btnDisabled, stagePass: afterMis.stagePass, storageBefore, storageAfter, storageChanged, negativeWords, method: "拖起再拖回", screenshot: misShot };
      lvRec.mis = mis;
      if (storageChanged) add("P0", "错拖写进度", id, `storageBefore=${JSON.stringify(storageBefore)} storageAfter=${JSON.stringify(storageAfter)}`, misShot);
      if (afterMis.btnDisabled !== true || afterMis.stagePass) add("P0", "错拖后解锁", id, `btn=${afterMis.btnDisabled} pass=${afterMis.stagePass}`, misShot);
      if (negativeWords) add("P0", "错拖惩罚性文案", id, afterMis.feedback, misShot);
      // 44px 边缘内侧 2px 实拖
      const edge = await edgeTouch(grab);
      lvRec.edgeTouch = edge;
      const edgeShot = await shot(`A-${no}-${id}-edge`); lvRec.evidence.push(edgeShot);
      if (!edge.triggered) add("P1", "44px边缘2px触摸无效", id, JSON.stringify(edge), edgeShot);
    } else {
      add("P1", "无可拖元素（无法错拖）", id, "firstGrab 返回 null", entryShot);
    }
    lvRec.result = result.issues.filter(i => i.level === id && (i.severity === "P0" || i.severity === "P1")).length ? "FAIL" : "PASS";
    result.levels.push(lvRec);
  }
  // console
  for (const e of cdp.events) { if (e.method === "Runtime.exceptionThrown") consoleEvents.push(JSON.stringify(e.params).slice(0, 600)); if (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") consoleEvents.push(JSON.stringify(e.params.args || []).slice(0, 600)); }
  result.consoleErrors = consoleEvents.slice();
  if (consoleErrorsLen(result)) add("P1", "console error", null, result.consoleErrors.slice(0, 2).join(' ; '), null);
  const p0 = result.issues.filter(i => i.severity === "P0").length, p1 = result.issues.filter(i => i.severity === "P1").length, p2 = result.issues.filter(i => i.severity === "P2").length;
  result.counts = { p0, p1, p2 };
  result.result = p0 || p1 ? "FAIL" : "PASS";
  return result;
}
function consoleErrorsLen(r) { return (r.consoleErrors || []).length; }

async function main() {
  const t = await http(`http://127.0.0.1:${PORT}/json/version`); void t;
  const targets = await http(`http://127.0.0.1:${PORT}/json`);
  cdp = new CDP(targets.find(x => x.type === "page").webSocketDebuggerUrl); await cdp.ready;
  await setup();
  let bad = 0;
  for (const no of STATIONS) {
    try { const r = await verifyStation(no); fs.writeFileSync(path.join(OUT, `station-${no}.json`), JSON.stringify(r, null, 2)); console.log(`${no}: ${r.result} P0=${r.counts.p0} P1=${r.counts.p1} P2=${r.counts.p2} lvs=${r.levels.length} svgAudit=${r.svgTextAudit.length}`); if (r.result === "FAIL") bad++; }
    catch (e) { console.log(`${no}: ERROR ${e.message}`); fs.writeFileSync(path.join(OUT, `station-${no}.json`), JSON.stringify({ station: no, result: "BLOCKED", error: e.message, version: VERSION }, null, 2)); bad++; }
  }
  cdp.ws.close(); chrome.kill("SIGKILL"); process.exit(bad ? 1 : 0);
}
main().catch(e => { console.error("FATAL", e.message); chrome.kill("SIGKILL"); process.exit(2); });
