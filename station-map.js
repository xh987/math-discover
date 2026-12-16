/* 站末「这一站的地图」共享模块
   用法：
     const MAP = StationMap.init({
       station: "04",
       levels: [{id,no,title,term,sym,trace}],
       progressKey: "math-inventor-...-v1",
       modalRoot: "modalRoot"
     });
     renderHome() 末尾调用 MAP.mountEntry(document.querySelector(".home"))
   数据只读 math_model_notes_v1，不写任何存储键。 */
(function(){
  "use strict";
  var NOTES_KEY = "math_model_notes_v1";
  var esc = function(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
    });
  };
  function readArray(key){
    try{
      var arr = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(arr) ? arr : [];
    }catch(e){ return []; }
  }
  function init(cfg){
    cfg = cfg || {};
    var levels = (cfg.levels || []).slice();
    var station = String(cfg.station == null ? "" : cfg.station);
    var modalId = cfg.modalRoot || "modalRoot";
    function modal(){ return document.getElementById(modalId); }
    function stationNotes(){
      return readArray(NOTES_KEY).filter(function(n){
        return n && String(n.station) === station;
      });
    }
    function latestByLevel(){
      var map = {};
      stationNotes().forEach(function(n){
        if(!n.level) return;
        var prev = map[n.level];
        if(!prev || (Number(n.ts) || 0) >= (Number(prev.ts) || 0)) map[n.level] = n;
      });
      return map;
    }
    function noteName(n){
      if(!n) return "这一关还没留下说法";
      if(n.skipped) return "你说：不想起名";
      var t = String(n.choice || n.text || "").trim();
      return t ? "「" + t + "」" : "（没写名字）";
    }
    function doneCount(){
      var done = readArray(cfg.progressKey);
      return levels.filter(function(lv){ return done.indexOf(lv.id) >= 0; }).length;
    }
    function entryHTML(){
      var b = document.createElement("button");
      b.type = "button";
      b.className = "btn station-map-entry";
      b.id = "stationMapBtn";
      b.textContent = cfg.entryLabel || "看这一站的地图";
      return b;
    }
    function mountEntry(home){
      if(!home) return false;
      var old = home.querySelector("#stationMapBtn");
      if(old) old.parentNode.removeChild(old);
      if(levels.length < 2 || doneCount() !== levels.length) return false;
      var foot = home.querySelector(".home-foot");
      if(!foot || !foot.parentNode) return false;
      var b = entryHTML();
      foot.parentNode.insertBefore(b, foot);
      b.addEventListener("click", openMap);
      return true;
    }
    function openMap(){
      var root = modal();
      if(!root) return;
      var latest = latestByLevel();
      var count = levels.filter(function(lv){ return latest[lv.id]; }).length;
      var nodes = levels.map(function(lv){
        var n = latest[lv.id];
        var name = noteName(n);
        return '<button type="button" class="map-node" data-id="' + esc(lv.id) + '" aria-label="第 ' + esc(lv.no) + ' 关 ' + esc(name) + '">' +
          '<span class="mn-name ' + (n ? "" : "missing") + '">' + esc(name) + '</span>' +
          '<span class="mn-term">数学上：' + esc(lv.term || "") + '</span>' +
          '<span class="mn-sym">' + esc(lv.sym || "") + '</span>' +
        '</button>';
      }).join("");
      var body = count
        ? '<div class="map-path">' + nodes + '</div>'
        : '<p class="sm-empty">这一站你还没起名，回去玩一关再来</p>';
      root.innerHTML =
        '<div class="overlay show" id="mapOverlay">' +
          '<div class="map-card" role="dialog" aria-modal="true" aria-label="这一站的地图">' +
            '<h2>你给这一站起的 ' + levels.length + ' 个名字</h2>' +
            body +
            '<button class="btn primary map-close" id="mapClose">关上</button>' +
          '</div>' +
          '<div id="mapDetailRoot"></div>' +
        '</div>';
      var close = root.querySelector("#mapClose");
      if(close) close.addEventListener("click", function(){ root.innerHTML = ""; });
      Array.prototype.forEach.call(root.querySelectorAll(".map-node"), function(b){
        b.addEventListener("click", function(){ openNode(b.getAttribute("data-id"), latest); });
      });
    }
    function openNode(id, latest){
      var lv = null;
      for(var i=0;i<levels.length;i++){ if(levels[i].id === id){ lv = levels[i]; break; } }
      var root = modal();
      var host = root && root.querySelector("#mapDetailRoot");
      if(!lv || !host) return;
      var n = (latest || latestByLevel())[id];
      var trace = (n && n.prompt) || lv.trace || "这一关的动作痕迹还没留下";
      host.innerHTML =
        '<div class="map-detail-mask" id="mapDetailMask">' +
          '<div class="map-detail-card" role="dialog" aria-modal="true" aria-label="第 ' + esc(lv.no) + ' 关的说法">' +
            '<div class="comp-kicker">第 ' + esc(lv.no) + ' 关</div>' +
            '<h3>' + esc(lv.title || "") + '</h3>' +
            '<div class="md-block"><span class="md-label">刚才你做了什么</span><p>' + esc(trace) + '</p></div>' +
            '<div class="md-block"><span class="md-label">你叫它</span><p>' + esc(noteName(n)) + '</p></div>' +
            '<div class="md-block"><span class="md-label">数学上叫什么</span><p>' + esc(lv.term || "") + '</p><p class="sym">' + esc(lv.sym || "") + '</p></div>' +
            '<button class="btn primary" id="mapDetailClose">回到地图</button>' +
          '</div>' +
        '</div>';
      var close = host.querySelector("#mapDetailClose");
      if(close) close.addEventListener("click", function(){ host.innerHTML = ""; });
    }
    return { mountEntry: mountEntry, openMap: openMap, openNode: openNode, latestByLevel: latestByLevel };
  }
  window.StationMap = { init: init };
})();
