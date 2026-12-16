/* 数学发明家 PWA · 离线壳
 * 预缓存已上线的站页 + 学习链 / 课程骨架 / 互动原型
 * 改动任何页面后，把 CACHE_VERSION 加 1，旧缓存会在激活时自动清理。
 */
const CACHE_VERSION = "math-inventor-v12";

const PAGES = [
  "./数学发明家-学习链.html",
  "./数学发明家-课程骨架.html",
  "./数学发明家-互动原型.html",
  "./数学发明家-第01站-认数与加减-分层操作版.html",
  "./数学发明家-第02站-乘除-分层操作版.html",
  "./数学发明家-第03站-大数与位值-分层操作版.html",
  "./数学发明家-第04站-分数与小数-分层操作版.html",
  "./数学发明家-第05站-运算律与字母-分层操作版.html",
  "./数学发明家-第06站-面积-分层操作版.html",
  "./数学发明家-第07站-因数与分数运算-分层操作版.html",
  "./数学发明家-第08站-比与比例-分层操作版.html",
  "./数学发明家-第09站-圆与圆柱-分层操作版.html",
  "./数学发明家-第10站-负数-分层操作版.html",
  "./数学发明家-第11站-有理数运算-分层操作版.html",
  "./数学发明家-第12站-代数式与整式-分层操作版.html",
  "./数学发明家-第13站-一元一次方程-分层操作版.html",
  "./数学发明家-第14站-几何语言与平行线-分层操作版.html",
  "./数学发明家-第15站-三角形-分层操作版.html",
  "./数学发明家-第16站-全等与轴对称-分层操作版.html",
  "./数学发明家-第17站-实数-分层操作版.html",
  "./数学发明家-第18站-整式乘除、因式分解与分式-分层操作版.html",
  "./数学发明家-第19站-二次根式-分层操作版.html",
  "./数学发明家-第20站-勾股定理-分层操作版.html",
  "./数学发明家-第21站-一次函数-分层操作版.html",
  "./数学发明家-第22站-一元二次方程-分层操作版.html",
  "./数学发明家-第23站-二次函数-分层操作版.html",
  "./数学发明家-第24站-相似与锐角三角函数-分层操作版.html",
  "./数学发明家-第25站-概率-分层操作版.html",
  "./数学发明家-第26站-变化有多快.html",
  "./数学发明家-第27站-切线.html",
  "./数学发明家-第28站-导数.html",
  "./数学发明家-第29站-累积.html",
  "./数学发明家-第30站-定积分.html",
  "./数学发明家-第31站-基本定理.html",
  "./数学发明家-第32站-极值与最优化.html",
  "./数学发明家-第33站-指数增长与衰减.html",
  "./数学发明家-第34站-简单的微分方程.html"
];

const ASSETS = [
  "./manifest.webmanifest",
  "./station-map.css",
  "./station-map.js",
  "./pwa/icon-192.png",
  "./pwa/icon-512.png",
  "./pwa/icon-maskable-192.png",
  "./pwa/icon-maskable-512.png"
];

const PRECACHE = [...PAGES, ...ASSETS];
const ENTRY = "./数学发明家-学习链.html";

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(cache => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function matchCached(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  // 兼容中文路径的不同百分号编码写法
  const url = new URL(request.url);
  try {
    const normalized = new URL(encodeURI(decodeURIComponent(url.pathname)) + url.search, url.origin);
    return (await caches.match(normalized.href)) || (await caches.match(normalized.pathname)) || undefined;
  } catch {
    return undefined;
  }
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cached = await matchCached(request);
    if (cached) return cached;

    try {
      return await fetch(request);
    } catch {
      if (request.mode === "navigate") {
        const entry = await caches.match(ENTRY);
        if (entry) return entry;
      }
      return new Response("离线状态下这个页面还没有被缓存。", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
