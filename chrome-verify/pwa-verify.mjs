import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/pwa-verify");
const PORT = 9666;
const PROFILE = path.join(ROOT, "chrome-verify/pwa-profile");
const BASE = "http://127.0.0.1:8765";
const ENTRY = BASE + "/" + encodeURIComponent("数学发明家-学习链.html");
const CHROME = "/Users/xh/.cache/chrome-for-testing/chrome/mac-158.0.8127.91/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";

fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu",
  "--disable-dev-shm-usage", "--hide-scrollbars",
  "about:blank"
], { stdio: ["ignore", "pipe", "pipe"] });
chrome.stderr.on("data", d => { if (process.env.CHROME_LOG) process.stderr.write(d); });

async function httpJson(url, method = "GET") {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(url, { method }); return await r.json(); } catch { await sleep(200); }
  }
  throw new Error("Chrome CDP 未就绪");
}

class CDP {
  constructor(wsUrl) {
    this.id = 0; this.pending = new Map(); this.handlers = new Map();
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = rej;
    });
    this.ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        (this.handlers.get(msg.method) || []).forEach(h => h(msg.params));
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  waitEvent(method, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("等待事件超时: " + method)), timeout);
      const h = p => { clearTimeout(t); this.handlers.set(method, (this.handlers.get(method) || []).filter(x => x !== h)); resolve(p); };
      this.on(method, h);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "JS 异常");
    return r.result.value;
  }
}

const main = async () => {
  const tab = await httpJson(`http://127.0.0.1:${PORT}/json/new?about:blank`, "PUT");
  const cdp = new CDP(tab.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");

  const goto = async (url) => {
    const loaded = cdp.waitEvent("Page.loadEventFired");
    await cdp.send("Page.navigate", { url });
    await loaded;
    await sleep(600);
  };

  // 1. 首次在线访问 + manifest + SW 注册
  await goto(ENTRY);
  const online = await cdp.eval(`(async () => {
    const imgSize = src => new Promise(res => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.onerror = () => res(null); i.src = src; });
    const reg = await navigator.serviceWorker.ready;
    const link = document.querySelector('link[rel=manifest]');
    const manifest = await (await fetch(link.href)).json();
    const icons = [];
    for (const ic of manifest.icons) icons.push({ src: ic.src, sizes: ic.sizes, purpose: ic.purpose, real: await imgSize(ic.src) });
    return {
      title: document.title,
      manifestHref: link ? link.getAttribute("href") : null,
      manifest,
      icons,
      scope: reg.scope,
      swState: reg.active ? reg.active.state : null,
      controller: !!navigator.serviceWorker.controller,
      display: matchMedia('(display-mode: standalone)').matches
    };
  })()`);

  check("http 打开入口页", online.title.includes("学习链"), online.title);
  check("manifest 被入口页引用", online.manifestHref === "./manifest.webmanifest", String(online.manifestHref));
  check("manifest 应用名/简称", online.manifest.name === "数学发明家 · 学习链" && online.manifest.short_name === "数学发明家",
    `${online.manifest.name} / ${online.manifest.short_name}`);
  check("standalone + 竖屏", online.manifest.display === "standalone" && online.manifest.orientation === "portrait",
    `${online.manifest.display} / ${online.manifest.orientation}`);
  check("主题色与背景色为暖纸色", online.manifest.theme_color === "#F8F3E8" && online.manifest.background_color === "#F8F3E8",
    `${online.manifest.theme_color} / ${online.manifest.background_color}`);
  check("start_url 指向学习链", decodeURIComponent(online.manifest.start_url) === "./数学发明家-学习链.html", online.manifest.start_url);
  const i192 = online.icons.find(i => i.sizes === "192x192" && i.purpose === "any");
  const i512 = online.icons.find(i => i.sizes === "512x512" && i.purpose === "any");
  check("192 图标真实尺寸", i192 && i192.real && i192.real[0] === 192 && i192.real[1] === 192, JSON.stringify(i192?.real));
  check("512 图标真实尺寸", i512 && i512.real && i512.real[0] === 512 && i512.real[1] === 512, JSON.stringify(i512?.real));
  check("SW 注册并激活", online.swState === "activated", `state=${online.swState} scope=${online.scope}`);

  // 2. 等待预缓存完成
  await sleep(2500);
  const cacheInfo = await cdp.eval(`(async () => {
    const names = await caches.keys();
    const cache = await caches.open('math-inventor-v1');
    const reqs = await cache.keys();
    const urls = reqs.map(r => decodeURIComponent(new URL(r.url).pathname));
    return { names, urls };
  })()`);
  const pagesCached = cacheInfo.urls.filter(u => u.endsWith(".html"));
  check("缓存库创建", cacheInfo.names.includes("math-inventor-v1"), cacheInfo.names.join(","));
  check("预缓存 28 个页面", pagesCached.length === 28, `html 缓存 ${pagesCached.length} 个`);
  const missing = [];
  const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  const listed = [...new Set([...swSrc.matchAll(/"(\.\/数学发明家-[^"]+\.html)"/g)].map(m => decodeURIComponent(m[1].slice(1))))];
  for (const p of listed) if (!cacheInfo.urls.includes(p)) missing.push(p);
  check("sw.js 清单全部命中缓存", listed.length === 28 && missing.length === 0, missing.length ? "缺 " + missing.join(",") : `清单 ${listed.length} 项`);

  // 3. 安装性（Chrome 官方判定）
  let installability = null;
  try {
    installability = await cdp.send("Page.getInstallabilityErrors");
    check("Chrome 判定可安装", Array.isArray(installability.installabilityErrors) && installability.installabilityErrors.length === 0,
      JSON.stringify(installability.installabilityErrors));
  } catch (e) {
    check("Chrome 判定可安装", false, "CDP 不支持: " + e.message);
  }
  const appManifest = await cdp.send("Page.getAppManifest");
  check("浏览器解析 manifest 无错误", !appManifest.errors || appManifest.errors.length === 0, JSON.stringify(appManifest.errors || []));

  // 4. 受控刷新（确认 SW 接管）
  await goto(ENTRY);
  const controlled = await cdp.eval(`!!navigator.serviceWorker.controller`);
  check("刷新后由 SW 接管", controlled === true, String(controlled));

  // 5. 断网测试
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const offlineEntry = async () => {
    await goto(ENTRY);
    return cdp.eval(`({ title: document.title, text: document.body.innerText, len: document.body.innerText.length, controlled: !!navigator.serviceWorker.controller })`);
  };
  const o1 = await offlineEntry();
  check("断网刷新入口页", o1.title.includes("学习链") && o1.len > 200 && o1.controlled,
    `title=${o1.title} 文本=${o1.len}字`);
  check("断网入口页内容完整", o1.text.includes("25 站") && o1.text.includes("认数与加减") && o1.text.includes("概率"),
    `含 25 站卡片=${o1.text.includes("25 站")} 含首站=${o1.text.includes("认数与加减")}`);

  const station = async (file) => {
    await goto(BASE + "/" + encodeURIComponent(file));
    return cdp.eval(`({ title: document.title, len: document.body.innerText.length, text: document.body.innerText, controlled: !!navigator.serviceWorker.controller })`);
  };
  const s1 = await station("数学发明家-第01站-认数与加减.html");
  check("断网打开第01站", s1.title.includes("第01站") && s1.len > 200 && s1.controlled && s1.text.includes("手指不够用"),
    `title=${s1.title} 文本=${s1.len}字 正文渲染=${s1.text.includes("手指不够用")}`);
  const s13 = await station("数学发明家-第13站-一元一次方程.html");
  check("断网打开第13站", s13.title.includes("第13站") && s13.len > 200 && s13.controlled && s13.text.includes("天平"),
    `title=${s13.title} 文本=${s13.len}字 正文渲染=${s13.text.includes("天平")}`);
  const s25 = await station("数学发明家-第25站-概率.html");
  check("断网打开第25站", s25.title.includes("第25站") && s25.len > 200 && s25.controlled, `title=${s25.title} 文本=${s25.len}字`);

  // 6. 截图证据（断网状态）
  await goto(ENTRY);
  fs.writeFileSync(path.join(OUT, "offline-entry.png"), Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await goto(BASE + "/" + encodeURIComponent("数学发明家-第20站-勾股定理.html"));
  const s20 = await cdp.eval(`({ title: document.title, len: document.body.innerText.length })`);
  fs.writeFileSync(path.join(OUT, "offline-station20.png"), Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  check("断网打开第20站", s20.title.includes("第20站") && s20.len > 200, `title=${s20.title} 文本=${s20.len}字`);

  // 恢复网络
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  const pass = results.filter(r => r.pass).length;
  console.log(`\n==== ${pass}/${results.length} 项通过 ====`);
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify({ results, online, cacheInfo, installability, appManifest: { errors: appManifest.errors, url: appManifest.url } }, null, 2));
  chrome.kill();
  process.exit(pass === results.length ? 0 : 1);
};

main().catch(async e => {
  console.error("测试脚本异常:", e);
  try { chrome.kill(); } catch {}
  process.exit(2);
});
