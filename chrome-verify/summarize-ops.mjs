import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./_env.mjs";

const BASE = path.join(ROOT, "chrome-verify/ops-verify");
const stations = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(BASE).filter(d => /^\d{2}$/.test(d)).sort();
const rows = [];

for (const st of stations) {
  const p = path.join(BASE, st, "result.json");
  if (!fs.existsSync(p)) { rows.push({ st, missing: true }); continue; }
  const r = JSON.parse(fs.readFileSync(p, "utf8"));
  const levels = r.levels || [];
  const pass = levels.filter(l => l.passed).length;
  const issues = [];
  for (const l of levels) {
    if (!l.passed) issues.push({ sev: "P0", type: "无法通过", level: l.id, detail: (l.final && l.final.feedback) || "" });
    if (l.entry.alreadyDone) issues.push({ sev: "P0", type: "进入即达成", level: l.id, detail: "" });
    if (l.stepCount && (l.stepCount < 2 || l.stepCount > 3)) issues.push({ sev: "P1", type: "动作数异常", level: l.id, detail: l.stepCount + " 步" });
    if (l.choices && l.choices.length) issues.push({ sev: "P1", type: "存在选项/输入", level: l.id, detail: JSON.stringify(l.choices) });
    if (l.touch && l.touch.down === 0) issues.push({ sev: "P1", type: "触摸事件未触发", level: l.id, detail: "" });
    if (l.layout.hOverflow) issues.push({ sev: "P1", type: "横向溢出", level: l.id, detail: "scrollW=" + l.layout.scrollW });
    if (l.layout.feedbackOccluded) issues.push({ sev: "P1", type: "反馈条被底栏遮挡", level: l.id, detail: "" });
    const realText = (l.layout.textIssues || []).filter(t => !/^(text|tspan)$/i.test(t.tag || ""));
    if (realText.length) issues.push({ sev: "P2", type: "文字截断", level: l.id, detail: realText.map(t => t.text).join(" | ") });
    if (l.mis && l.mis.storageChanged) issues.push({ sev: "P1", type: "错拖却写进度", level: l.id, detail: "" });
    if (l.mis && l.mis.negativeWords) issues.push({ sev: "P2", type: "负向文案", level: l.id, detail: l.mis.feedback });
    if (l.mis && l.mis.btnDisabled === false) issues.push({ sev: "P1", type: "错拖后按钮解锁", level: l.id, detail: "" });
    if (l.passed && !l.modal) issues.push({ sev: "P1", type: "完成弹层缺失", level: l.id, detail: "" });
    if (l.modal && l.modal.overflowY) issues.push({ sev: "P2", type: "完成弹层滚动", level: l.id, detail: "" });
    if (l.passed && l.persistence && l.persistence.cardDone === false) issues.push({ sev: "P1", type: "刷新后进度丢失", level: l.id, detail: "" });
    if (l.errors && l.errors.length) issues.push({ sev: "P1", type: "console 报错", level: l.id, detail: l.errors.map(e => e.text).join(" | ").slice(0, 160) });
    if (l.draggables && l.draggables.min && Math.min(l.draggables.min.w, l.draggables.min.h) < 24) {
      issues.push({ sev: "P2", type: "热区过小", level: l.id, detail: `${l.draggables.min.id || l.draggables.min.cls || l.draggables.min.tag} ${l.draggables.min.w}x${l.draggables.min.h}px` });
    }
  }
  const minAll = levels.map(l => l.draggables && l.draggables.min).filter(Boolean)
    .reduce((m, d) => (!m || Math.min(d.w, d.h) < Math.min(m.w, m.h)) ? d : m, null);
  rows.push({ st, pass, total: levels.length, minAll, issues });
}

for (const r of rows) {
  if (r.missing) { console.log(`${r.st}\tMISSING`); continue; }
  console.log(`${r.st}\t${r.pass}/${r.total}\t${r.pass === r.total ? "PASS" : "FAIL"}\tmin=${r.minAll ? r.minAll.w + "x" + r.minAll.h : "-"}\tissues=${r.issues.length}`);
}
console.log("\n--- issues ---");
for (const r of rows) {
  if (r.missing) continue;
  for (const i of r.issues) console.log(`${i.sev}\t${r.st}\t${i.level}\t${i.type}\t${i.detail}`);
}
