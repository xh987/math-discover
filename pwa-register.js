/* 数学发明家 PWA · 注册脚本（只做注册，不碰页面内容） */
(function () {
  if (!("serviceWorker" in navigator)) return;

  function register() {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).then(function (reg) {
      // 有更新时立刻激活，下次打开即为新版本
      reg.addEventListener("updatefound", function () {
        var sw = reg.installing;
        if (!sw) return;
        sw.addEventListener("statechange", function () {
          if (sw.state === "installed" && navigator.serviceWorker.controller) {
            sw.postMessage({ type: "SKIP_WAITING" });
          }
        });
      });
    }).catch(function (err) {
      console.warn("[PWA] Service Worker 注册失败：", err);
    });
  }

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
})();
