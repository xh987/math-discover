import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, outDir, CHROME } from "./_env.mjs";

/*
 * 按站号区间批量跑分层操作版验收（真实触摸，375×667）。
 * 用法: node chrome-verify/verify-range.mjs <start> <end>
 * 每站读取 ops-configs/<NN>.json；缺配方 -> 明确 SKIP，不冒充 PASS。
 * 退出码：全部 PASS（含 SKIP）为 0；有任何一关 FAIL 或脚本报错为 1。
 */

const nums = process.argv.slice(2).filter(a => /^\d+$/.test(a)).map(Number);
if (nums.length < 2) {
  console.error("用法: node chrome-verify/verify-range.mjs <start> <end>");
  process.exit(2);
}
const [start, end] = nums;

if (!CHROME) {
  console.log("[SKIP] 未找到 Chrome / Chromium 可执行文件，无法做真实触摸验收。");
  console.log("       可设置 CHROME_PATH=/path/to/chrome 后重跑。本次不产出任何 PASS 结论。");
  process.exit(0);
}

const summary = [];
for (let n = start; n <= end; n++) {
  const no = String(n).padStart(2, "0");
  const config = path.join(ROOT, "chrome-verify/ops-configs", `${no}.json`);
  if (!fs.existsSync(config)) {
    console.log(`[SKIP] 第${no}站：缺少配方 chrome-verify/ops-configs/${no}.json，本区间不覆盖该站`);
    summary.push({ station: no, status: "SKIP" });
    continue;
  }
  const out = outDir("ops", no);
  console.log(`\n===== 第${no}站 分层操作版验收 =====`);
  const r = spawnSync(process.execPath, [
    path.join(ROOT, "chrome-verify/verify-ops.mjs"), no,
    `--config=${config}`, `--out=${out}`
  ], { stdio: "inherit", cwd: ROOT });

  let row = { station: no, status: "ERROR", pass: 0, fail: 0, error: null };
  const resultFile = path.join(out, "result.json");
  if (r.status !== 0) {
    row.error = `verify-ops 退出码 ${r.status}`;
  } else if (fs.existsSync(resultFile)) {
    const rep = JSON.parse(fs.readFileSync(resultFile, "utf8"));
    const levels = rep.levels || [];
    row.pass = levels.filter(l => l.passed).length;
    row.fail = levels.filter(l => !l.passed).length;
    row.status = row.fail === 0 && levels.length > 0 ? "PASS" : "FAIL";
    row.failedIds = levels.filter(l => !l.passed).map(l => l.id);
    row.feedbackOccluded = levels.filter(l => l.layout && l.layout.feedbackOccluded).map(l => l.id);
  } else {
    row.error = "未生成 result.json";
  }
  summary.push(row);
  console.log(`第${no}站：${row.status}（通过 ${row.pass}，失败 ${row.fail}）${row.error ? " " + row.error : ""}`);
}

const sdir = outDir("range");
fs.writeFileSync(path.join(sdir, `summary-${start}-${end}.json`), JSON.stringify({ generatedAt: new Date().toISOString(), summary }, null, 2));

const bad = summary.filter(s => s.status === "FAIL" || s.status === "ERROR");
const passed = summary.filter(s => s.status === "PASS");
const skipped = summary.filter(s => s.status === "SKIP");
console.log(`\n区间 ${String(start).padStart(2, "0")}–${String(end).padStart(2, "0")}：PASS ${passed.length} 站，FAIL ${bad.length} 站，SKIP ${skipped.length} 站`);
if (bad.length) {
  console.log("FAILED: " + bad.map(s => `第${s.station}站${s.failedIds ? "(" + s.failedIds.join(",") + ")" : ""}`).join("、"));
  process.exitCode = 1;
}
