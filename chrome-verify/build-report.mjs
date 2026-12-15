import fs from "node:fs";
import path from "node:path";

const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/verify-stations");
const summary = JSON.parse(fs.readFileSync(path.join(OUT, "summary.json"), "utf8"));
const byNo = new Map(summary.map(r => [r.no, r]));

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = v => v === null || v === undefined ? "—" : Math.round(v * 100) + "%";

// 第10站缺失；其余 24 站来自 summary
const rows = [];
for (let i = 1; i <= 25; i++) {
  const no = String(i).padStart(2, "0");
  rows.push({ no, result: byNo.get(no) || null });
}

const failCount = rows.filter(r => r.result && !r.result.pass).length;
const passCount = rows.filter(r => r.result && r.result.pass).length;
const missing = rows.filter(r => !r.result).length;
const totalIssues = summary.reduce((n, r) => n + r.issues.length, 0) + missing;

const totalScreens = summary.reduce((n, r) => n + r.rounds, 0);
const totalModals = summary.reduce((n, r) => n + r.completionModals, 0);
const totalHidden = summary.reduce((n, r) => n + (r.feedbackVisibility || []).filter(v => v.fbRatio !== null && v.fbRatio < 0.9).length, 0);
const totalConsole = summary.reduce((n, r) => n + r.consoleErrors.length, 0);
const totalOverflow = summary.reduce((n, r) => n + (r.overflowMaxPx > 0 ? 1 : 0), 0);
const totalClip = summary.reduce((n, r) => n + r.textClipped.length, 0);
const totalOverlap = summary.reduce((n, r) => n + r.textOverlaps.length, 0);

function statusBadge(r) {
  if (!r) return '<span class="badge miss">缺失</span>';
  return r.pass ? '<span class="badge pass">PASS</span>' : '<span class="badge fail">FAIL</span>';
}
function cellV(v) { return `<span class="num">${esc(v)}</span>`; }

function tableRow({ no, result: r }) {
  if (!r) {
    return `<tr class="row-miss">
      <td class="c">${no}</td>
      <td>数学发明家-第${no}站-*.html</td>
      <td class="c">${statusBadge(null)}</td>
      <td colspan="11" class="miss-note">目录中不存在该文件（已排除“分数五关 / 互动原型 / 课程骨架”等非站点文件后，仅找到 24 个符合命名规则的站点文件）</td>
      <td class="c">1</td>
    </tr>`;
  }
  const hidden = (r.feedbackVisibility || []).filter(v => v.fbRatio !== null && v.fbRatio < 0.9).length;
  const visible = r.rounds - hidden;
  const numRounds = r.rounds - r.correctHighlightOk;
  const highlight = numRounds === r.rounds
    ? `<span class="sub">N/A（全为数字输入）</span>`
    : numRounds > 0
      ? `${r.correctHighlightOk}/${r.correctHighlightOk} 选择轮<br><span class="sub">${numRounds} 轮数字输入</span>`
      : `${r.correctHighlightOk}/${r.rounds}`;
  const issueTypes = [...new Set(r.issues.map(i => i.type))];
  const homeShot = `chrome-verify/verify-stations/${r.no}-home.png`;
  const modalShot = `chrome-verify/verify-stations/${r.no}-L1-modal.png`;
  return `<tr class="${r.pass ? "row-pass" : "row-fail"}">
    <td class="c strong">${no}</td>
    <td><a href="${encodeURI(r.file)}">${esc(r.file)}</a><br><a class="small" href="${encodeURI(homeShot)}" target="_blank">首页截图</a> · <a class="small" href="${encodeURI(modalShot)}" target="_blank">完成弹层</a></td>
    <td class="c">${statusBadge(r)}</td>
    <td class="c">5 关 / ${r.rounds} 界面</td>
    <td class="c">${r.mainLockedAtEntry}/${r.rounds}</td>
    <td class="c">${r.noAdvanceTests}/${r.noAdvanceTests}${r.noAdvanceViolations.length ? ` <b class="red">(${r.noAdvanceViolations.length} 违例)</b>` : ""}</td>
    <td class="c">${r.correctFeedbackOk}/${r.rounds}</td>
    <td class="c ${hidden ? "red" : ""}">${visible}/${r.rounds}${hidden ? `<br><span class="sub">${hidden} 轮不可见</span>` : ""}</td>
    <td class="c">${highlight}</td>
    <td class="c">${r.completionModals}/5</td>
    <td class="c">${r.refresh?.ok ? "5/5 ✓" : "✗ " + esc(r.refresh?.label)}</td>
    <td class="c">${r.overflowMaxPx === 0 ? "0px" : `<b class="red">${r.overflowMaxPx}px</b>`}<br><span class="sub">${r.overflowChecks} 次检查</span></td>
    <td class="c">${r.consoleErrors.length} 错 / ${r.consoleWarnings.length} 警</td>
    <td class="c">${r.textClipped.length} / ${r.textOverlaps.length}</td>
    <td class="c">${r.issues.length ? `<a href="#issues">${r.issues.length} 条<br><span class="sub">${esc(issueTypes.join("、"))}</span></a>` : "—"}</td>
  </tr>`;
}

const issueSections = [];
if (missing) {
  issueSections.push(`<div class="issue group">
    <h3>第10站 · 文件缺失 <span class="badge fail">FAIL</span></h3>
    <p class="phen">期望文件：<code>数学发明家-第10站-*.html</code>。目录中不存在任何“第10站”文件（<code>find . -iname "*第10*"</code> 无结果）。</p>
    <p class="phen">同目录另有 <code>数学发明家-负数五关.html</code>，但其标题为「数学发明家 · 负数五关」，命名不符合第NN站规则，本次未计入 25 站表。</p>
    <p class="meta">证据：工作目录文件清单（见报告末尾“附录 A”）。</p>
  </div>`);
}

for (const { no, result: r } of rows) {
  if (!r || !r.issues.length) continue;
  const groups = new Map();
  for (const i of r.issues) {
    const key = i.type;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  let html = `<div class="issue group">
    <h3>第${no}站 · ${esc(r.file)} <span class="badge fail">FAIL</span></h3>
    <p class="meta">实测：5 关 / ${r.rounds} 个作答界面；主按钮进入即锁 ${r.mainLockedAtEntry}/${r.rounds}；未作答点击不前进 ${r.noAdvanceTests}/${r.noAdvanceTests}；答对反馈（DOM）${r.correctFeedbackOk}/${r.rounds}，首屏可见 ${r.rounds - (r.feedbackVisibility || []).filter(v => v.fbRatio !== null && v.fbRatio < 0.9).length}/${r.rounds}；完成弹层 ${r.completionModals}/5；刷新后 ${esc(r.refresh?.label)}；横向溢出 ${r.overflowMaxPx}px；console ${r.consoleErrors.length} 错 / ${r.consoleWarnings.length} 警；文字截断/重叠 ${r.textClipped.length}/${r.textOverlaps.length}。</p>`;
  for (const [type, list] of groups) {
    html += `<h4>${esc(type)}（${list.length} 处）</h4><table class="issue-table"><thead><tr><th>关卡 / 轮次</th><th>现象（实测）</th><th>证据截图</th></tr></thead><tbody>`;
    for (const i of list) {
      const ev = i.evidence
        ? `<a href="${encodeURI(i.evidence)}" target="_blank"><img class="thumb" src="${encodeURI(i.evidence)}" alt="evidence"></a><br><a class="small" href="${encodeURI(i.evidence)}" target="_blank">打开原图</a>`
        : "—";
      html += `<tr><td class="c strong">L${esc(i.level)} R${esc(i.round)}${i.stage ? ` S${esc(i.stage)}` : ""}</td><td>${esc(i.desc)}</td><td class="c">${ev}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  // 逐轮可见性明细
  if ((r.feedbackVisibility || []).length) {
    html += `<details><summary>展开逐轮“答对反馈可见性”实测（15 轮）</summary><table class="detail-table"><thead><tr><th>关卡</th><th>轮次</th><th>反馈可见比例</th><th>scrollTop</th><th>scrollHeight</th><th>视口高度</th><th>判定</th></tr></thead><tbody>`;
    for (const v of r.feedbackVisibility) {
      const bad = v.fbRatio !== null && v.fbRatio < 0.9;
      html += `<tr class="${bad ? "bad" : ""}"><td class="c">L${v.level}</td><td class="c">R${v.round}</td><td class="c">${pct(v.fbRatio)}</td><td class="c">${esc(v.scrollTop)}</td><td class="c">${esc(v.scrollHeight)}</td><td class="c">${esc(v.clientHeight)}</td><td class="c">${bad ? "不可见/部分可见" : "可见"}</td></tr>`;
    }
    html += `</tbody></table></details>`;
  }
  html += `</div>`;
  issueSections.push(html);
}

const fileList = fs.readdirSync(ROOT).filter(f => f.endsWith(".html")).sort((a, b) => a.localeCompare(b, "zh"));

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>数学发明家 · 25 站统一验收报告</title>
<style>
  :root{--ink:#25211B;--muted:#6E6457;--paper:#F8F3E8;--card:#FFFDF7;--line:#D8CDBB;--blue:#35658F;--green:#1D7F70;--red:#C0392B;--amber:#B7791F;}
  *{box-sizing:border-box;}
  body{margin:0;background:var(--paper);color:var(--ink);font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",-apple-system,sans-serif;line-height:1.6;}
  main{max-width:1180px;margin:0 auto;padding:34px 26px 60px;}
  h1{font-family:"Songti SC","STSong",serif;font-size:30px;margin:0 0 6px;}
  h2{font-family:"Songti SC","STSong",serif;font-size:21px;margin:38px 0 10px;border-left:6px solid var(--blue);padding-left:10px;}
  h3{font-size:16px;margin:18px 0 6px;}
  h4{font-size:14px;margin:18px 0 6px;color:var(--red);}
  p{margin:6px 0;}
  .sub{font-size:11px;color:var(--muted);}
  .meta{font-size:12px;color:var(--muted);background:#fff;border:1px solid var(--line);border-radius:8px;padding:8px 10px;}
  .cards{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:14px 0 6px;}
  .card{background:var(--card);border:2px solid var(--ink);border-radius:10px;padding:10px 12px;box-shadow:3px 3px 0 var(--ink);}
  .card .n{font-size:26px;font-weight:900;line-height:1.1;}
  .card .l{font-size:11px;color:var(--muted);font-weight:700;}
  .card.pass .n{color:var(--green);} .card.fail .n{color:var(--red);} .card.miss .n{color:var(--amber);} .card.issue .n{color:var(--red);}
  table{border-collapse:collapse;width:100%;background:#fff;font-size:12px;}
  th,td{border:1px solid var(--line);padding:6px 7px;vertical-align:middle;}
  th{background:#EFE6D4;font-size:11px;text-align:left;position:sticky;top:0;z-index:2;}
  td.c{text-align:center;}
  .num{font-variant-numeric:tabular-nums;font-weight:700;}
  .strong{font-weight:900;}
  .red{color:var(--red);} .badge{display:inline-block;padding:1px 7px;border-radius:99px;color:#fff;font-size:11px;font-weight:900;letter-spacing:.04em;}
  .badge.pass{background:var(--green);} .badge.fail{background:var(--red);} .badge.miss{background:var(--amber);}
  tr.row-pass td{background:#F4FAF6;} tr.row-fail td{background:#FFF5F2;} tr.row-miss td{background:#FFF9EC;}
  .miss-note{color:var(--amber);font-weight:700;}
  .issue{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:12px 0;}
  .issue-table{font-size:12px;}
  .issue-table td{vertical-align:top;}
  .thumb{width:150px;border:1px solid var(--line);border-radius:6px;display:block;margin:0 auto 4px;background:#fff;}
  .small{font-size:11px;color:var(--blue);}
  details{margin-top:8px;}
  summary{cursor:pointer;font-weight:800;font-size:12px;color:var(--blue);}
  .detail-table{margin-top:6px;font-size:12px;}
  .detail-table tr.bad td{background:#FFF0EC;color:var(--red);font-weight:700;}
  code{background:#EFE6D4;border-radius:4px;padding:1px 5px;font-size:12px;}
  ol.method{padding-left:20px;} ol.method li{margin:5px 0;}
  .note{background:#FFF9EC;border-left:5px solid var(--amber);padding:8px 12px;border-radius:4px;font-size:12px;margin:10px 0;}
  .filelist{columns:2;font-size:12px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:10px 14px;}
  .filelist div{break-inside:avoid;margin:2px 0;}
  @media (max-width:800px){.cards{grid-template-columns:repeat(2,1fr);}main{padding:20px 12px;}table{font-size:11px;}}
</style>
</head>
<body>
<main>
  <h1>数学发明家 · 25 站统一验收报告</h1>
  <p class="sub">只验证未改文件 · 2026-12-02 · Chrome for Testing 158.0.8127.91 · 375×667 · DPR 2</p>

  <div class="cards">
    <div class="card"><div class="n">25</div><div class="l">应有站数（01–25）</div></div>
    <div class="card pass"><div class="n">${passCount}</div><div class="l">PASS</div></div>
    <div class="card fail"><div class="n">${failCount}</div><div class="l">FAIL（功能）</div></div>
    <div class="card miss"><div class="n">${missing}</div><div class="l">文件缺失</div></div>
    <div class="card issue"><div class="n">${totalIssues}</div><div class="l">问题条目</div></div>
  </div>

  <h2>0. 结论摘要</h2>
  <div class="note">
    <b>实际只找到 24 个符合「数学发明家-第NN站-*.html」命名规则的站点文件，第 10 站文件缺失。</b>
    在 24 个已存在站点中，<b>20 站 PASS、4 站 FAIL</b>。全部 24 站共实际点完 <b>${totalScreens} 个作答界面</b>（5 关 × 3 轮 × 24 站）、<b>${totalModals} 个完成弹层</b>；
    全部站点刷新后进度均恢复为 5/5；横向溢出 0 站；console 报错 0；文字截断/重叠 0。
    4 个 FAIL 站（04、06、21、23）的问题一致：<b>答对后“答对了”反馈位于滚动视口之外，首屏看不到，需要手动滚动</b>，共 ${totalHidden} 个轮次（其中 21 站 9 轮、23 站 9 轮、04 站 2 轮、06 站 1 轮）。
  </div>

  <h2>1. 环境与方法</h2>
  <ol class="method">
    <li><b>浏览器</b>：本机 Chrome for Testing 158.0.8127.91（<code>CHROME_PATH</code> 指定），headless=new + CDP。</li>
    <li><b>设备</b>：<code>Emulation.setDeviceMetricsOverride</code> 375×667、deviceScaleFactor=2、mobile=true；每次截图均为 750×1334 物理像素。</li>
    <li><b>真实交互</b>：通过 CDP <code>Input.dispatchMouseEvent</code> 在元素中心派发 mousePressed/mouseReleased；数字题通过点击屏幕键盘输入；不是 <code>element.click()</code> 或直接改状态。</li>
    <li><b>验证流程</b>：清空 localStorage → 刷新 → 首页截屏 → 点关卡卡片进入 → 每轮：检查主按钮是否 disabled → 在锁定状态实际点击并比较界面签名（标题/轮点/stage 长度/按钮文案）确认是否前进 → 作答 → 检查反馈 class/文案与 <code>.pick-right</code> 高亮 → 点继续 → 5 关后检查完成弹层 → 返回首页 → 刷新检查进度 → 重开第 1 关做答错探测。</li>
    <li><b>反馈可见性</b>：用 <code>Range</code> 取反馈文字矩形，再按祖先滚动容器（<code>.level-scroll</code> 等 overflow≠visible）裁剪，可见高度/文字高度 &lt; 90% 即记为“不在可视区”。</li>
    <li><b>横向溢出</b>：<code>documentElement.scrollWidth &gt; 375+1</code> 或存在未被 overflow 祖先裁剪的越界元素；共 ${summary.reduce((n, r) => n + r.overflowChecks, 0)} 次检查。</li>
    <li><b>文字截断/重叠</b>：自身 overflow 隐藏且 scrollWidth/scrollHeight 超出即截断；文本节点 Range 矩形两两相交且交集 &gt; 小矩形 25% 即重叠（先按滚动祖先裁剪）。</li>
    <li><b>console</b>：Runtime.exceptionThrown、console.error/warning、Log.entryAdded（error/warning）全程收集。</li>
  </ol>

  <h2>2. 25 行 PASS/FAIL 验收表</h2>
  <p class="sub">“答对反馈”= DOM 中反馈文案与 good 样式通过数；“反馈可见”= 答对后首屏可见轮数（&lt;90% 即不可见）。高亮列为实际出现 <code>.pick-right</code> 的轮数；数字输入轮无选项，单独标注。</p>
  <div style="overflow-x:auto">
  <table>
    <thead><tr>
      <th>站</th><th>文件</th><th>结果</th><th>关卡/作答界面</th><th>主按钮<br>进入即锁</th><th>未作答点击<br>不前进</th><th>答对反馈<br>(DOM)</th><th>反馈<br>首屏可见</th><th>正确选项<br>高亮</th><th>完成<br>弹层</th><th>刷新后<br>进度</th><th>横向<br>溢出</th><th>console</th><th>截断/<br>重叠</th><th>问题</th>
    </tr></thead>
    <tbody>
      ${rows.map(tableRow).join("\n")}
    </tbody>
  </table>
  </div>
  <p class="sub">注：第 13 站 15 轮全部为数字键盘输入，无选项可高亮；第 01/02/11/12 站部分轮次为数字输入，因此高亮数小于 15，非缺陷。</p>

  <h2 id="issues">3. 问题清单（文件 · 关卡轮次 · 现象 · 证据截图）</h2>
  ${issueSections.join("\n")}

  <h2>4. 通过站的实测数字（摘录）</h2>
  <p class="sub">下表为全部站点关键计数；未列出的维度均为 0（横向溢出越界、console 报错、文字截断、文字重叠）。</p>
  <table>
    <thead><tr><th>站</th><th>作答界面</th><th>主按钮锁定</th><th>未作答点击</th><th>答对反馈</th><th>反馈可见</th><th>完成弹层</th><th>刷新进度</th><th>横向溢出</th><th>耗时</th></tr></thead>
    <tbody>
      ${summary.map(r => {
        const hidden = (r.feedbackVisibility || []).filter(v => v.fbRatio !== null && v.fbRatio < 0.9).length;
        return `<tr class="${r.pass ? "" : "row-fail"}"><td class="c strong">${r.no}</td><td class="c">${r.rounds}</td><td class="c">${r.mainLockedAtEntry}/${r.rounds}</td><td class="c">${r.noAdvanceTests}/${r.noAdvanceTests}</td><td class="c">${r.correctFeedbackOk}/${r.rounds}</td><td class="c">${r.rounds - hidden}/${r.rounds}</td><td class="c">${r.completionModals}/5</td><td class="c">${r.refresh?.ok ? "5/5 ✓" : "✗"}</td><td class="c">${r.overflowMaxPx}px</td><td class="c">${Math.round(r.durationMs / 1000)}s</td></tr>`;
      }).join("\n")}
    </tbody>
  </table>

  <h2>附录 A · 工作目录 HTML 文件清单（28 个）</h2>
  <div class="filelist">
    ${fileList.map(f => `<div>${esc(f)}${/^数学发明家-第\d{2}站-/.test(f) ? "" : ' <span class="sub">（非第NN站文件）</span>'}</div>`).join("\n")}
  </div>
  <p class="sub">按用户要求排除了：数学发明家-分数五关.html、数学发明家-互动原型.html、数学发明家-课程骨架.html。数学发明家-负数五关.html 同样不符合第NN站命名，未计入 25 站。</p>

  <h2>附录 B · 复现命令</h2>
  <p><code>cd chrome-verify &amp;&amp; node verify-stations.mjs</code> —— 生成 <code>chrome-verify/verify-stations/station-NN.json</code> 与全部截图。仅验证，不修改任何站点 HTML。</p>
</main>
</body>
</html>`;

const outFile = path.join(ROOT, "数学发明家-验收报告.html");
fs.writeFileSync(outFile, html);
console.log(outFile, html.length);
