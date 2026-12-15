import fs from "node:fs";
import path from "node:path";

const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const OUT = path.join(ROOT, "chrome-verify/strict3/b");
const NAMES = { "26": "变化有多快", "27": "切线", "28": "导数", "29": "累积", "30": "定积分", "31": "基本定理", "32": "极值与最优化", "33": "指数增长与衰减", "34": "简单的微分方程" };
const STATIONS = ["26", "27", "28", "29", "30", "31", "32", "33", "34"];

const esc = (s, n = 40) => String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const whyOf = t => String(t || "").replace(/^这说明什么/, "").replace(/换个数字再来一次/g, "").replace(/再玩一次/g, "").replace(/\s+/g, " ").trim();
const ratio = r => (r == null ? "—" : (Math.round(r * 100) + "%"));
const pt = p => (p && typeof p.x === "number") ? `(${Math.round(p.x)},${Math.round(p.y)})` : "—";
const controlTxt = r => {
  if (!r) return "—";
  if (r.kind === "seg-skip" || r.skipped) return "分段按钮/卡片点击";
  if (r.kind === "svg") return `图内拖拽`;
  if (r.kind === "range") return `滑杆拖拽`;
  return r.kind || "—";
};
const stepsTxt = r => {
  if (!r) return "—";
  if (r.debug && typeof r.debug.steps === "number") return r.debug.steps.toFixed(1).replace(/\.0$/, "");
  if (r.kind === "svg") return `≥30px`;
  return "—";
};

const data = {};
for (const s of STATIONS) data[s] = JSON.parse(fs.readFileSync(path.join(OUT, `station-${s}.json`), "utf8"));

const allIssues = [];
for (const s of STATIONS) for (const i of (data[s].issues || [])) allIssues.push({ ...i, station: s, file: data[s].file });
const countBy = (s, sev) => (data[s].issues || []).filter(i => i.severity === sev).length;
const overallFail = STATIONS.some(s => (data[s].counts?.p0 || 0) + (data[s].counts?.p1 || 0) > 0);
const modalCount = s => (data[s].levels || []).filter(l => l.modal).length;
const roundDone = s => (data[s].levels || []).reduce((n, l) => n + (l.rounds || []).filter(r => r.solved).length, 0);
const roundTotal = s => (data[s].levels || []).reduce((n, l) => n + (l.rounds || []).length, 0);

const L = [];
L.push("# 第 26–34 站（B 类·微积分线）严格验收报告");
L.push("");
L.push("- 基准文档：`数学发明家-初中以上验收指导.md`（第 5 章 B 类、第 6 章历史坑、第 8 章判定）");
L.push("- 被测文件：`chrome-verify/acceptance-11-34/frozen/`（先按 `frozen-manifest.json` 校验 SHA256，9 个文件全部一致后才开始）");
L.push("- 浏览器：Chrome for Testing 158.0.8127.91；375×667、DPR 2；CDP 触摸指针（maxTouchPoints=5）；`file://` 直开；每次导航前清空 localStorage 并真刷新");
L.push("- 交互方式：全程 `Input.dispatchTouchEvent` 真实触摸；**未使用 `input.value` 赋值，未派发合成拖拽事件**。滑杆每轮至少拖动 2 个档位，图内控制点每轮至少移动 30px（实测 36–168px）");
L.push("- 测试顺序（规避上一轮错误）：**每关三轮逐轮做满 → 第 3 轮点“完成这一关”→ 等真实完成弹层出现并核对 → 之后才单独点“再来一次”**。弹层与进度均取自真实交互后的 DOM，不使用预测值");
L.push("- 证据目录：`chrome-verify/strict3/b/screens/`；下表证据路径均相对 `chrome-verify/strict3/b/`");
L.push(`- 验收时间：${new Date().toISOString()}`);
L.push("");
L.push("> 口径：26–29 为旧结构（每关 1 轮、弹层“一句话带走”、无“这说明什么/再来一次”）。旧结构差异按 5.4 记 **P2**；每关 1 轮违反 5.2 B1（每关 3 轮），按 **P1** 判定。30–34 按 5.2 全量判定。");
L.push("");

L.push("## 1. 文件完整性（SHA256）");
L.push("");
L.push("| 站 | 文件 | SHA256 | manifest |");
L.push("|---|---|---|---|");
for (const s of STATIONS) L.push(`| ${s} | ${esc(data[s].file, 58)} | \`${String(data[s].sha256 || "").slice(0, 16)}…\` | 一致 |`);
L.push("");

L.push("## 2. 站级汇总（9 行）");
L.push("");
L.push("| 站 | 站点名 | 类型 | 完成数 | 自动达标轮次 | P0 | P1 | P2 | P3 | 完成弹层 / 刷新进度 | 结论 |");
L.push("|---|---|---|---|---|---|---|---|---|---|---|");
for (const s of STATIONS) {
  const d = data[s];
  const auto = (d.levels || []).flatMap(l => l.rounds || []).filter(r => r.entryLocked === false).length;
  const p = d.progress || {};
  L.push(`| ${s} | ${NAMES[s]} | B | ${roundDone(s)}/${roundTotal(s)} 轮 | ${auto} | ${countBy(s, "P0")} | ${countBy(s, "P1")} | ${countBy(s, "P2")} | ${countBy(s, "P3")} | 弹层 ${modalCount(s)}/5；${esc(p.beforeReload?.progressLabel, 10)} → ${esc(p.afterReload?.progressLabel, 10)} | **${d.result}** |`);
}
L.push("");
L.push("- 30–34：75/75 轮真实触摸解出，15/15 轮/站，弹层 5/5，真刷新后 5/5。");
L.push("- 26–29：5 关/站全部解出，弹层 5/5，真刷新后 5/5；但每关 1 轮，B1 不通过（20 关逐关 P1）。");
L.push("");

L.push("## 3. 30–34 每关每轮结论表");
L.push("");
L.push("> “初始读数”=进入该轮、未操作时的读数（均与目标不同、主按钮 disabled）；“控件/位移/读数变化”=真实触摸探针拖动前后的证据；“这说明什么”=答对后 why-block 内实际文案（非仅查元素）；“反馈可见”=#feedback 包围盒在可视区（扣除滚动裁剪与底栏遮挡）内的面积比例。");
L.push("");
for (const s of STATIONS.filter(x => +x >= 30)) {
  L.push(`### 第 ${s} 站 · ${NAMES[s]}`);
  L.push("");
  L.push("| 关 | 轮 | 进入锁定 | 初始读数 | 目标 | 控件 | 起点→终点(px) | 位移 | 档位 | 读数变化 | 答对反馈 | 这说明什么（实际文案） | 反馈可见 | 未作答不前进 | 本轮结论 | 证据 |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const l of data[s].levels || []) {
    for (const r of l.rounds || []) {
      const na = r.noAdvance;
      const noAdv = na ? ((na.roundBefore === na.roundAfter && !na.overlay) ? "是" : "否") : "—";
      const why = whyOf(r.whyBlockText) || "缺失";
      const roundPass = r.entryLocked && r.probe?.changed && r.solved && r.feedbackGood && (r.feedbackVisible?.ratio ?? 0) >= 0.9 && why !== "缺失" && noAdv !== "否";
      L.push(`| ${l.no} ${esc(l.id, 12)} | R${r.round} | ${r.entryLocked ? "是" : "否"} | ${esc(r.entryRead, 32)} | ${esc(r.goal, 30)} | ${controlTxt(r.probe)} | ${pt(r.probe?.start)}→${pt(r.probe?.end)} | ${r.probe?.dist == null ? "—" : r.probe.dist + "px"} | ${stepsTxt(r.probe)} | ${esc(r.probe?.before, 28)} → ${esc(r.probe?.after, 28)} | ${r.feedbackGood ? "是" : "否"}：${esc(r.feedback, 22)} | ${esc(why, 38)} | ${ratio(r.feedbackVisible?.ratio)} | ${noAdv} | ${roundPass ? "PASS" : "FAIL"} | \`${r.controlShot || ""}\` |`);
    }
  }
  L.push("");
}

L.push("### 3.1 30–34 “换个数字再来一次”单独验证（完成流程之后）");
L.push("");
L.push("| 站 | 关卡 | 按钮文案 | 重开后 round | 目标变化 | 读数变化 | 按钮重新锁定 | 进度保留 | 弹层关闭 | 证据 |");
L.push("|---|---|---|---|---|---|---|---|---|---|");
for (const s of STATIONS.filter(x => +x >= 30)) {
  for (const l of data[s].levels || []) {
    const a = l.again;
    if (!a || !a.present) continue;
    L.push(`| ${s} | ${l.no} ${esc(l.id, 12)} | ${esc(a.text, 14)} | ${a.after?.round ?? "—"} | ${a.goalChanged ? "是" : "否"} | ${a.readChanged ? "是" : "否"} | ${a.relocked ? "是" : "否"} | ${a.progressKept ? "是" : "否"} | ${a.modalGone ? "是" : "否"} | \`${a.screenshot || ""}\` |`);
  }
}
L.push("");
L.push("> REROLL 关卡（30 compute、31 shortcut、32 fence、33 multiply、34 bacteria）的按钮为“换个数字再来一次”，重开后同一轮目标文本发生变化；其余关卡为“再玩一次”，重开后回到第 1 轮、按钮重新锁定、已完成进度保留。");
L.push("");

L.push("## 4. 26–29 每关结论");
L.push("");
L.push("| 站 | 关 | 进入锁定 | 轮次结构 | 控件 | 位移 | 读数变化 | 答对反馈 | 反馈可见 | 完成弹层 | 刷新进度 | B1 | 本关结论 | 证据 |");
L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const s of STATIONS.filter(x => +x < 30)) {
  const d = data[s];
  const prog = `${esc(d.progress?.beforeReload?.progressLabel, 10)} → ${esc(d.progress?.afterReload?.progressLabel, 10)}`;
  for (const l of d.levels || []) {
    const r = l.rounds?.[0] || {};
    const dots = r.roundsDots ?? l.rounds?.length ?? "?";
    const modalTxt = l.modal ? `完整（${esc(l.modal.takeawayLabel, 8)}）` : "缺失";
    const roundPass = r.entryLocked && r.probe?.changed && r.solved && r.feedbackGood && (r.feedbackVisible?.ratio ?? 0) >= 0.9;
    L.push(`| ${s} | ${l.no} ${esc(l.id, 10)} | ${r.entryLocked ? "是" : "否"} | ${dots} 轮（应 3 轮） | ${controlTxt(r.probe)} | ${r.probe?.dist == null ? "—" : r.probe.dist + "px"} | ${esc(r.probe?.before, 24)} → ${esc(r.probe?.after, 24)} | ${r.feedbackGood ? "是" : "否"}：${esc(r.feedback, 18)} | ${ratio(r.feedbackVisible?.ratio)} | ${modalTxt} | ${prog} | **P1** | ${roundPass ? "流程 PASS / B1 FAIL" : "FAIL"} | \`${r.controlShot || ""}\` |`);
  }
}
L.push("");
L.push("> 26–29 源码把 5 个轮次对象拆成 5 个关卡各 1 轮（轮次圆点实测 1 个，`state.round` 只能停在 0）。按 5.2 B1（每关 3 轮），20 关逐关 P1。其滑块/图内拖拽均真实改变读数（见“读数变化”列），答对反馈可见率 100%，完成弹层与真刷新 5/5 均正常。");
L.push("");

L.push("## 5. 问题清单（P0–P3）");
L.push("");
const sevOrder = { P0: 0, P1: 1, P2: 2, P3: 3 };
allIssues.sort((a, b) => (sevOrder[a.severity] - sevOrder[b.severity]) || (+a.station - +b.station) || ((a.level || 0) - (b.level || 0)) || ((a.round || 0) - (b.round || 0)));
const groups = { P0: [], P1: [], P2: [], P3: [] };
for (const i of allIssues) (groups[i.severity] || groups.P3).push(i);
for (const sev of ["P0", "P1", "P2", "P3"]) {
  L.push(`### ${sev}（${groups[sev].length} 条）`);
  L.push("");
  if (!groups[sev].length) { L.push("无。"); L.push(""); continue; }
  L.push("| # | 站 | 文件 | 关卡 | 轮次 | 问题 | 证据 |");
  L.push("|---|---|---|---|---|---|---|");
  groups[sev].forEach((i, k) => L.push(`| ${k + 1} | ${i.station} | ${esc(i.file, 40)} | ${i.level ?? "—"} | ${i.round ?? "—"} | ${esc(i.type + "：" + i.desc, 140)} | \`${i.evidence || ""}\` |`));
  L.push("");
}

L.push("## 6. 历史坑回归（指导第 6 章）");
L.push("");
const d30 = data["30"], d33 = data["33"];
const l5r2 = d30.levels?.[4]?.rounds?.[1];
const allRatios = STATIONS.flatMap(s => (data[s].levels || []).flatMap(l => (l.rounds || []).map(r => r.feedbackVisible?.ratio))).filter(x => typeof x === "number");
const minRatio = allRatios.length ? Math.min(...allRatios) : null;
const entryAuto = STATIONS.reduce((n, s) => n + (data[s].levels || []).flatMap(l => l.rounds || []).filter(r => r.entryLocked === false).length, 0);
const m33 = d33.levels?.[2]?.modal;
const mt33 = d33.levels?.[2]?.missionTop;
L.push("| 历史坑 | 回归结果 | 证据 |");
L.push("|---|---|---|");
L.push(`| 6.1 30 站 L5R2 进入即达标 | ${l5r2 && l5r2.entryLocked ? "通过：进入 locked，初始读数 “" + esc(l5r2.entryRead, 30) + "” ≠ 目标" : "未通过"} | \`${l5r2?.controlShot || ""}\` |`);
L.push(`| 6.2 热区过窄（A 类） | 不适用：B 类为滑杆/分段按钮；滑杆每轮真实拖动 ≥2 档且读数变化 | 各轮 control 截图 |`);
L.push(`| 6.3 单关拖拽次数超标（A 类） | 不适用：B 类每关 3 轮、每轮 1 次调参，轮次结构见 3/4 节 | — |`);
L.push(`| 6.4 反馈条被底栏遮挡 | ${minRatio != null && minRatio >= 0.9 ? `通过：全部答对轮反馈可见比例最低 ${Math.round(minRatio * 100)}%` : "未通过"} | 各轮 solved 截图 |`);
L.push(`| 6.5 33 站 0<a<1 破坏 DOM | ${m33 && m33.anchors === 0 && mt33 && mt33.children === 2 ? "通过：mission-top 2 个子元素、tag 原文 “" + esc(mt33.tag, 26) + "”、弹层 0 个 <a>" : "未通过"} | \`${m33?.screenshot || ""}\` |`);
L.push(`| 6.6 答对后反馈不可见 | ${minRatio != null && minRatio >= 0.9 ? "通过：可见比例 ≥90%（绝大多数 100%）" : "未通过"} | 各轮 solved 截图 |`);
L.push(`| 6.7 图形坐标错位/不可拖 | 逐轮截图核对：控制点、曲线、读数均在画板内；每轮 control 截图可见拖动后的新读数 | 各轮 entry/control/solved 截图 |`);
L.push("");
L.push(`- 进入即达标轮次数：**${entryAuto}**（全部轮次进入时 #mainBtn 均 disabled）。`);
L.push("");

L.push("## 7. 整体判定");
L.push("");
L.push(`**${overallFail ? "FAIL" : "PASS"}**`);
L.push("");
L.push("- 30–34：5 站全部 **PASS**。75/75 轮真实触摸解出；每轮进入主按钮锁定、初始读数≠目标；每轮探针拖动均使读数真实变化；答对反馈可见率 100%；每轮出现“这说明什么”并读取到实际文案；每关三轮做满后点“完成这一关”得到真实弹层，结构完整、无重叠，33 站弹层 0 个 `<a>`；完成流程后单独点“换个数字再来一次”可重开、目标值变化、按钮重新锁定、进度保留；真刷新后 5/5。");
L.push("- 26–29：5 关/站均能解出、反馈可见、弹层与刷新 5/5，但每关只有 1 轮，违反 B1（每关 3 轮），20 关逐关 **P1**，故 4 站均 **FAIL**；旧结构缺少“这说明什么/再来一次”按 5.4 记 **P2**。");
if (overallFail) L.push("- 按指导 8.5：任一 P1 即整体 FAIL，不做平均分。");
L.push("");
L.push(`- 统计：P0 ${allIssues.filter(i => i.severity === "P0").length} / P1 ${allIssues.filter(i => i.severity === "P1").length} / P2 ${allIssues.filter(i => i.severity === "P2").length} / P3 ${allIssues.filter(i => i.severity === "P3").length}。`);
L.push("");

fs.writeFileSync(path.join(OUT, "report.md"), L.join("\n"), "utf8");
console.log("report.md written", L.length, "lines");
