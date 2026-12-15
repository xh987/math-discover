import fs from "node:fs";
import path from "node:path";

// 严格验收汇总：读取 strict-a/ 与 strict-b/ 结果，产出 summary.json + issues.md
// 用法: node build-strict-summary.mjs <roundDir>
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const BASE = path.join(ROOT, "chrome-verify/acceptance-11-34");
const roundDir = process.argv[2] || "round1";
const DIR = path.join(BASE, roundDir);
const MANIFEST = JSON.parse(fs.readFileSync(path.join(BASE, "frozen-manifest.json"), "utf8"));

const A = [11,12,13,14,15,16,17,18,19,20,21,22,23,24,25];
const B = [26,27,28,29,30,31,32,33,34];
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };

const rows = [], allIssues = [];
const add = (station, type, sev, level, round, desc, evidence) =>
  allIssues.push({ station, type, severity: sev, level, round, desc, evidence: evidence || null });

// ---- A 类 ----
for (const n of A) {
  const no = String(n).padStart(2, "0");
  const r = readJson(path.join(DIR, "strict-a", `station-${no}.json`));
  if (!r || r.result === "BLOCKED") {
    rows.push({ station: no, type: "A", result: "BLOCKED", p0: 1, p1: 0, p2: 0, note: r?.error || "缺结果" });
    add(no, "证据缺失", "P0", "-", "-", r?.error || "未找到 strict-a 结果", null);
    continue;
  }
  const c = r.counts || { p0: 0, p1: 0, p2: 0 };
  for (const i of (r.issues || [])) add(no, i.type, i.severity, i.level || "-", "-", i.desc, i.evidence);
  // 错拖覆盖：104 关里需 67 关补测；这里统计有 mis 记录的关卡数
  const misCovered = (r.levels || []).filter(l => l.mis && l.mis.storageBefore != null).length;
  rows.push({ station: no, type: "A", levels: (r.levels || []).length, misCovered,
    p0: c.p0, p1: c.p1, p2: c.p2,
    result: r.result, mainIssue: (r.issues || [])[0] ? `${r.issues[0].severity} ${r.issues[0].type}` : "—",
    evidence: `strict-a/station-${no}.json`, fileSha256: r.fileSha256 });
}

// ---- B 类 ----
for (const n of B) {
  const no = String(n).padStart(2, "0");
  const r = readJson(path.join(DIR, "strict-b", `station-${no}.json`));
  if (!r || r.result === "BLOCKED") {
    rows.push({ station: no, type: "B", result: "BLOCKED", p0: 1, p1: 0, p2: 0, note: r?.error || "缺结果" });
    add(no, "证据缺失", "P0", "-", "-", r?.error || "未找到 strict-b 结果", null);
    continue;
  }
  const c = r.counts || { p0: 0, p1: 0, p2: 0 };
  for (const i of (r.issues || [])) add(no, i.type, i.severity, i.level || "-", i.round || "-", i.desc, i.evidence);
  const rounds = (r.levels || []).reduce((s, l) => s + (l.rounds || []).length, 0);
  const screens = (r.levels || []).reduce((s, l) => s + (l.rounds || []).reduce((t, x) => t + (x.evidence || []).length, 0), 0);
  rows.push({ station: no, type: "B", levels: (r.levels || []).length, rounds, screens,
    p0: c.p0, p1: c.p1, p2: c.p2, result: r.result,
    mainIssue: (r.issues || [])[0] ? `${r.issues[0].severity} ${r.issues[0].type}` : "—",
    evidence: `strict-b/station-${no}.json`, fileSha256: r.fileSha256 });
}

const totalP0 = rows.reduce((s, r) => s + (r.p0 || 0), 0);
const totalP1 = rows.reduce((s, r) => s + (r.p1 || 0), 0);
const totalP2 = rows.reduce((s, r) => s + (r.p2 || 0), 0);
const blocked = rows.filter(r => r.result === "BLOCKED").length;
// 26–29 按 B1 每关轮次数非3 → P1 FAIL，连带整体 FAIL（口径已定）
const legacyFail = rows.filter(r => ["26","27","28","29"].includes(r.station) && r.p1 > 0).length;
const overall = (blocked || totalP0 || totalP1) ? "FAIL" : (totalP2 ? "PASS（带问题）" : "PASS");

const summary = {
  version: MANIFEST.version, frozenAt: MANIFEST.frozenAt, round: roundDir,
  generatedAt: new Date().toISOString(),
  stations: rows,
  totals: { p0: totalP0, p1: totalP1, p2: totalP2, blocked, legacyFail },
  overall,
  note: "26–29 站每关仅 1 轮，按指导 B1 判 P1 FAIL（口径：不豁免）。overall 与验收报告结论一致。"
};
fs.writeFileSync(path.join(DIR, "summary.json"), JSON.stringify(summary, null, 2));

// issues.md
const lines = [`# 严格验收问题清单（${roundDir}，版本 ${MANIFEST.version}）`, "",
  `**overall: ${overall}** · P0=${totalP0} P1=${totalP1} P2=${totalP2} · BLOCKED=${blocked}`, ""];
for (const sev of ["P0", "P1", "P2"]) {
  lines.push(`## ${sev}`, "");
  const list = allIssues.filter(i => i.severity === sev);
  if (!list.length) lines.push("（无）", "");
  for (const i of list) lines.push(`- [${sev}] 站${i.station} ${i.type}${i.level !== "-" ? ` L${i.level}` : ""}${i.round !== "-" ? `R${i.round}` : ""}：${String(i.desc).slice(0, 200)}${i.evidence ? ` · 证据 \`${i.evidence}\`` : ""}`);
  lines.push("");
}
fs.writeFileSync(path.join(DIR, "issues.md"), lines.join("\n"));

console.log(`汇总完成 ${roundDir}: overall=${overall} P0=${totalP0} P1=${totalP1} P2=${totalP2} blocked=${blocked}`);
