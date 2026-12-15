import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// A 类 11–25 站批量验收。用法: node run-ops-round.mjs <roundDir> [start] [end]
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const roundDir = process.argv[2] || "round1";
const start = +(process.argv[3] || 11);
const end = +(process.argv[4] || 25);
const OUTROOT = path.join(ROOT, "chrome-verify/acceptance-11-34", roundDir);
fs.mkdirSync(OUTROOT, { recursive: true });

for (let n = start; n <= end; n++) {
  const no = String(n).padStart(2, "0");
  const out = path.join(OUTROOT, `station-${no}`);
  const profile = path.join(OUTROOT, `.ops-${no}-${Date.now()}`);
  console.log(`\n===== A 类 第${no}站 =====`);
  const r = spawnSync("node", [
    "chrome-verify/verify-ops.mjs", no,
    `--out=${out}`,
    `--profile=${profile}`,
  ], { cwd: ROOT, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  const lines = (r.stdout + r.stderr).split("\n").filter(l => /PASS|FAIL|done ->|Error/.test(l));
  console.log(lines.slice(-12).join("\n"));
  if (r.status !== 0) console.log(`[${no}] 脚本退出码 ${r.status}`);
}
console.log("\nA 类批量完成");
