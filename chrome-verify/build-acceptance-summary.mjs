import fs from "node:fs";
import path from "node:path";

// 汇总第 N 轮验收结果 -> summary.json + issues.md
// 用法: node build-acceptance-summary.mjs <roundDir>
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const BASE = path.join(ROOT, "chrome-verify/acceptance-11-34");
const roundDir = process.argv[2] || "round1";
const DIR = path.join(BASE, roundDir);

const A = [11,12,13,14,15,16,17,18,19,20,21,22,23,24,25];
const B = [26,27,28,29,30,31,32,33,34];

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } }

const rows = [];
const allIssues = [];
const addIssue = (station, type, sev, level, desc, evidence) => {
  allIssues.push({ station, type, sev, level, desc, evidence });
};

// ---- A 类 11–25 ----
for (const n of A) {
  const no = String(n);
  const r = readJson(path.join(DIR, `station-${String(n).padStart(2, "0")}`, "result.json"));
  if (!r) { rows.push({ station: no, type: "A", result: "BLOCKED", note: "缺 result.json" }); addIssue(no, "证据缺失", "P0", "-", "未找到 result.json", null); continue; }
  const levels = r.levels || [];
  const passed = levels.filter(l => l.passed).length;
  const issues = [];
  for (const l of levels) {
    const lvId = l.id || "?";
    if (!l.passed) { issues.push("P0 无法通过"); addIssue(no, "关卡无法通过", "P0", lvId, (l.final && l.final.feedback) || "", null); }
    if (l.entry && l.entry.alreadyDone) { issues.push("P0 进入即达标"); addIssue(no, "进入即达标", "P0", lvId, "", l.entry.screenshot); }
    if (l.stepCount < 2 || l.stepCount > 3) { issues.push("P1 步骤数=" + l.stepCount); addIssue(no, "步骤数异常", "P1", lvId, String(l.stepCount), null); }
    // 指导 A5：input[type=range] 不算选择题/文本输入，单独计数。过滤掉 range。
    const realChoices = (l.choices || []).filter(c => !(c.tag === "INPUT" && c.type === "range"));
    if (realChoices.length) { issues.push("P1 选项/输入"); addIssue(no, "存在选择题/输入", "P1", lvId, JSON.stringify(realChoices), null); }
    if (l.layout && l.layout.hOverflow) { issues.push("P1 横向溢出"); addIssue(no, "横向溢出", "P1", lvId, "scrollW=" + l.layout.scrollW, null); }
    if (l.layout && l.layout.feedbackOccluded) { issues.push("P1 反馈被遮挡"); addIssue(no, "反馈被底栏遮挡", "P1", lvId, "", null); }
    const realText = ((l.layout && l.layout.textIssues) || []).filter(t => !/^(text|tspan)$/i.test(t.tag || ""));
    if (realText.length) { issues.push("P2 文字截断"); addIssue(no, "文字截断", "P2", lvId, realText.map(t => t.text).join(" | "), null); }
    if (l.mis && l.mis.storageChanged) { issues.push("P0 错拖写进度"); addIssue(no, "错拖写进度", "P0", lvId, "", l.mis.screenshot); }
    if (l.mis && l.mis.negativeWords) { issues.push("P2 负向文案"); addIssue(no, "负向文案", "P2", lvId, l.mis.feedback, null); }
    if (l.mis && l.mis.btnDisabled === false) { issues.push("P1 错拖后解锁"); addIssue(no, "错拖后解锁", "P1", lvId, "", l.mis.screenshot); }
    if (l.passed && !l.modal) { issues.push("P0 完成弹层缺失"); addIssue(no, "完成弹层缺失", "P0", lvId, "", null); }
    if (l.passed && l.persistence && l.persistence.cardDone === false) { issues.push("P0 刷新进度丢失"); addIssue(no, "刷新进度丢失", "P0", lvId, "", null); }
    if ((l.errors || []).length) { issues.push("P1 console"); addIssue(no, "console 报错", "P1", lvId, l.errors.map(e => e.text).join(" | ").slice(0, 160), null); }
    if (l.draggables && l.draggables.min && Math.min(l.draggables.min.w, l.draggables.min.h) < 44) {
      issues.push("P1 热区<44"); addIssue(no, "必需热区小于44", "P1", lvId, `${l.draggables.min.id || l.draggables.min.cls || l.draggables.min.tag} ${l.draggables.min.w}x${l.draggables.min.h}`, null);
    }
  }
  const p0 = issues.filter(i => i.startsWith("P0")).length;
  const p1 = issues.filter(i => i.startsWith("P1")).length;
  const p2 = issues.filter(i => i.startsWith("P2")).length;
  rows.push({ station: no, type: "A", levels: `${passed}/${levels.length}`, p0, p1, p2,
    result: (passed === levels.length && p0 === 0 && p1 === 0) ? (p2 ? "PASS（带问题）" : "PASS") : "FAIL",
    mainIssue: issues[0] || "—", evidence: `station-${String(n).padStart(2, "0")}/` });
}

// ---- B 类 26–34 ----
for (const n of B) {
  const no = String(n);
  // 26–29 走专用验收器（legacy），30–34 走通用脚本（verify-b）
  const isLegacy = n <= 29;
  const subdir = isLegacy ? "legacy" : "verify-b";
  const r = readJson(path.join(DIR, subdir, `station-${no}.json`));
  if (!r) { rows.push({ station: no, type: "B", result: "BLOCKED", note: "缺 station json" }); addIssue(no, "证据缺失", "P0", "-", "未找到 station json", null); continue; }
  if (isLegacy) {
    const issues = r.issues || [];
    const p0 = r.p0 || 0, p1 = r.p1 || 0, p2 = r.p2 || 0;
    rows.push({ station: no, type: "B", levels: `${(r.levels || []).filter(l => l.solved && l.solved.btnDisabled === false).length}/5`,
      p0, p1, p2, result: r.result || "FAIL",
      mainIssue: issues.find(i => i.sev !== "P2")?.type || (p2 ? "旧结构差异（1轮/无新反馈模块）" : "—"),
      evidence: `legacy/station-${no}.json` });
    for (const i of issues) addIssue(no, i.type, i.sev, `L${i.level}`, i.desc, i.evidence);
  } else {
    const issues = r.issues || [];
    const p0 = issues.filter(i => i.severity !== "P2" && /进度|弹层|前进|达成|无法完成|验收中断|console/.test(i.type)).length;
    const p1 = issues.filter(i => i.severity !== "P2" && !/进度|弹层|前进|达成|无法完成|验收中断|console/.test(i.type)).length;
    const p2 = issues.filter(i => i.severity === "P2").length;
    const pass = r.pass === true;
    rows.push({ station: no, type: "B", levels: `${r.rounds || 0}/${(r.levels || 0) * 3}`,
      p0, p1, p2, result: pass ? (p2 ? "PASS（带问题）" : "PASS") : "FAIL",
      mainIssue: issues[0] ? `${issues[0].type}@L${issues[0].level}R${issues[0].round}` : "—",
      evidence: `verify-b/station-${no}.json` });
    for (const i of issues) addIssue(no, i.type, i.severity || (p0 ? "P0" : "P1"), `L${i.level}R${i.round}`, i.desc, i.evidence);
  }
}

const counts = rows.reduce((a, r) => { a[r.result] = (a[r.result] || 0) + 1; return a; }, {});
const summary = {
  round: roundDir,
  generatedAt: new Date().toISOString(),
  stations: rows,
  totals: { PASS: counts["PASS"] || 0, "PASS（带问题）": counts["PASS（带问题）"] || 0, FAIL: counts["FAIL"] || 0, BLOCKED: counts["BLOCKED"] || 0 },
  issueCounts: { P0: allIssues.filter(i => i.sev === "P0").length, P1: allIssues.filter(i => i.sev === "P1").length, P2: allIssues.filter(i => i.sev === "P2").length },
  overall: (counts["FAIL"] || counts["BLOCKED"]) ? "FAIL" : "PASS",
};
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, "summary.json"), JSON.stringify(summary, null, 2));

// issues.md
let md = `# 第 ${roundDir} 轮问题清单\n\n`;
md += `## 汇总\n\n| 站 | 类型 | 关卡/轮次 | P0 | P1 | P2 | 结果 | 主要问题 |\n|---|---|---|---|---|---|---|---|\n`;
for (const r of rows) md += `| ${r.station} | ${r.type} | ${r.levels || "—"} | ${r.p0 || 0} | ${r.p1 || 0} | ${r.p2 || 0} | ${r.result} | ${r.mainIssue} |\n`;
md += `\n总计：PASS ${summary.totals.PASS}，PASS（带问题）${summary.totals["PASS（带问题）"]}，FAIL ${summary.totals.FAIL}，BLOCKED ${summary.totals.BLOCKED}\n`;
md += `P0 ${summary.issueCounts.P0}，P1 ${summary.issueCounts.P1}，P2 ${summary.issueCounts.P2}\n\n`;
md += `## 问题明细\n\n`;
const order = { P0: 0, P1: 1, P2: 2 };
allIssues.sort((a, b) => (order[a.sev] ?? 9) - (order[b.sev] ?? 9) || +a.station - +b.station);
for (const i of allIssues) md += `- [${i.sev}] 站${i.station} ${i.level} ${i.type}：${i.desc}${i.evidence ? `（证据 ${i.evidence}）` : ""}\n`;
fs.writeFileSync(path.join(DIR, "issues.md"), md);

console.log(JSON.stringify(summary.totals));
console.log(`overall=${summary.overall} issues P0=${summary.issueCounts.P0} P1=${summary.issueCounts.P1} P2=${summary.issueCounts.P2}`);
