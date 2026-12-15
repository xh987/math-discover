import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/*
 * 验收脚本公共环境：仓库根目录 / Chrome 路径 / 运行产物目录
 * - ROOT 由本文件位置推导，不再硬编码作者机器路径
 * - Chrome 支持 CHROME_PATH 覆盖，否则按常见安装位置探测（Linux / macOS / Windows）
 * - 所有运行产物写到 chrome-verify/.out/ 下（已在 .gitignore 中忽略）
 */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUT_ROOT = process.env.VERIFY_OUT
  ? path.resolve(process.env.VERIFY_OUT)
  : path.join(ROOT, "chrome-verify", ".out");

const CANDIDATES = [
  process.env.CHROME_PATH,
  "/opt/google/chrome/chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
];

export function findChrome() {
  for (const c of CANDIDATES) {
    if (!c) continue;
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return null;
}

export const CHROME = findChrome();

/** 没有浏览器时明确跳过（退出码 0，但绝不冒充 PASS） */
export function requireChrome() {
  if (CHROME) return CHROME;
  console.log("[SKIP] 未找到 Chrome / Chromium 可执行文件。");
  console.log("       可设置环境变量 CHROME_PATH=/path/to/chrome 后重跑。");
  console.log("       本次不产出任何 PASS 结论。");
  process.exit(0);
}

/** 明确的跳过：打印原因并用 0 退出（用于仓库里缺失的固定数据） */
export function skip(reason, detail) {
  console.log(`[SKIP] ${reason}`);
  if (detail) console.log("       " + String(detail).split("\n").join("\n       "));
  console.log("       本次不产出任何 PASS 结论。");
  process.exit(0);
}

export function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
export function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }

/** 取（并创建）chrome-verify/.out 下的产物目录 */
export function outDir(...parts) {
  const d = path.join(OUT_ROOT, ...parts);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
