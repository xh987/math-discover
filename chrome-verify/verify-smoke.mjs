import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ROOT, outDir } from "./_env.mjs";

/*
 * 静态冒烟验收（不需要浏览器）：
 *  1. 34 个站页 + 学习链 + 入口存在
 *  2. 每个站页内联 <script> 语法可解析
 *  3. 学习链里指向站页的链接都能找到文件
 *  4. sw.js 预缓存清单里的每个资源都在仓库里
 * 用法: node chrome-verify/verify-smoke.mjs
 */

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? "  → " + detail : ""}`);
}

const stationFiles = fs.readdirSync(ROOT)
  .filter(f => /^数学发明家-第\d{2}站-.*\.html$/.test(f))
  .sort((a, b) => a.localeCompare(b, "zh"));

check("34 个站页齐全", stationFiles.length === 34, `实际 ${stationFiles.length} 个`);

let scriptBlocks = 0;
const syntaxErrors = [];
for (const f of stationFiles) {
  const html = fs.readFileSync(path.join(ROOT, f), "utf8");
  const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  scriptBlocks += blocks.length;
  blocks.forEach((code, i) => {
    try { new vm.Script(code, { filename: `${f}#script${i}` }); }
    catch (e) { syntaxErrors.push(`${f} 第 ${i + 1} 个内联脚本: ${e.message}`); }
  });
}
check(`内联脚本语法（${scriptBlocks} 块）`, syntaxErrors.length === 0, syntaxErrors.slice(0, 5).join("\n"));

const chain = path.join(ROOT, "数学发明家-学习链.html");
check("学习链存在", fs.existsSync(chain));
if (fs.existsSync(chain)) {
  const html = fs.readFileSync(chain, "utf8");
  const hrefs = [...html.matchAll(/href="([^"]+\.html)"/g)].map(m => decodeURIComponent(m[1].replace(/^\.\//, "")));
  const missing = hrefs.filter(h => !fs.existsSync(path.join(ROOT, h)));
  check(`学习链站页链接（${hrefs.length} 个）`, missing.length === 0, missing.join("、"));
  check("学习链接入 34 站", hrefs.filter(h => /第\d{2}站/.test(h)).length === 34, `实际 ${hrefs.filter(h => /第\d{2}站/.test(h)).length}`);
}

const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
const listOf = name => {
  const m = sw.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1].replace(/^\.\//, "")) : null;
};
const pages = listOf("PAGES");
const assets = listOf("ASSETS");
check("sw.js 预缓存清单可解析", !!pages && !!assets);
if (pages && assets) {
  const precache = [...pages, ...assets];
  const missing = precache.filter(p => !fs.existsSync(path.join(ROOT, decodeURIComponent(p))));
  check(`sw.js 预缓存资源（${precache.length} 项）`, missing.length === 0, missing.join("、"));
}

const failed = results.filter(r => !r.ok);
const dir = outDir("smoke");
fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
console.log(`\nDONE ${results.length} 项，FAIL ${failed.length} 项`);
if (failed.length) process.exitCode = 1;
