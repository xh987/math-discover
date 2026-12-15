import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// B 类 30–34 站批量验收。用法: node run-b-round.mjs <roundDir> [stationsCsv]
const ROOT = "/Users/xh/Documents/data/trae_work/数学发明家";
const roundDir = process.argv[2] || "round1";
const stations = process.argv[3] || "30,31,32,33,34";
const OUTROOT = path.join(ROOT, "chrome-verify/acceptance-11-34", roundDir);
const OUT = path.join(OUTROOT, "verify-b");
fs.mkdirSync(OUT, { recursive: true });

const portBase = roundDir === "round1" ? 9570 : 9580;
let idx = 0;
for (const no of stations.split(",").map(s => s.trim()).filter(Boolean)) {
  const port = portBase + idx++;
  const profile = path.join(OUTROOT, `.bpf-${no}-${Date.now()}`);
  console.log(`\n===== B 类 第${no}站 =====`);
  const r = spawnSync("node", [
    "chrome-verify/verify-b-acceptance.mjs",
    `--stations=${no}`,
    `--out=${OUT}`,
    `--port=${port}`,
    `--profile=${profile}`,
  ], { cwd: ROOT, encoding: "utf8", maxBuffer: 30 * 1024 * 1024 });
  const lines = (r.stdout + r.stderr).split("\n").filter(l => /PASS \||FAIL \||ERROR:|DONE|ERR/.test(l));
  console.log(lines.slice(-8).join("\n"));
  if (r.status !== 0) console.log(`[${no}] 脚本退出码 ${r.status}`);
}
console.log("\nB 类批量完成");
