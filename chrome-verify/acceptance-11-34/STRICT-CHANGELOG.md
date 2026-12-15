# 严格验收改动记录（13 条新口径）

> 本轮作废此前 `验收报告.md` 的 PASS 结论，按用户 13 条新口径重做。
> 所有改动均为**验收工具/脚本**，站点 HTML 冻结后未再改动（15/16 站热区修复在冻结前已入库）。

## 一、版本冻结（前置第 1 条）

- 非 git 仓库 → 采用 SHA256 hash manifest + 冻结只读副本。
- `frozen-manifest.json`：24 站 HTML 的 SHA256、版本 `v2.0-frozen-20261204`、冻结时间。
- `frozen/`：24 个 HTML 只读副本，所有验收脚本只读此目录。
- 15/16 站热区修复的 hash 已记入 manifest（见下）。

## 二、新写/改造的验收脚本

### 1. `strict-a.mjs`（A 类 11–25 站）
- 用途：67 关错拖补测（实际覆盖全部 104 关，统一新标准）、bbox 检查、SVG 文本告警逐条定性、首页计数、44px 边缘 2px 触摸、console 按站隔离。
- 读 frozen 副本，截图相对路径，每关补 `result/severity/evidence`。

### 2. `strict-b.mjs`（B 类 26–34 站）
- 用途：30–34 的 75 轮 + 26–29 的 20 关，真实触摸解题（禁 `input.value`+派发），逐轮 entry/control/solved 截图，读数前后，why 文案，再来一次实点，L5R2 初值，弹层检查。
- 读 frozen 副本；26–29 按 B1 判 P1 FAIL。

### 3. `build-strict-summary.mjs`
- 汇总 strict-a/strict-b 结果，产出 `summary.json`（overall 与报告一致）+ `issues.md`。

### 4. `strict-recipes.json`
- 3 个复杂轮次（32/test R2、34/solution R2/R3、34/predict R3）的精确解题配方（真实触摸）。

## 三、调试过程中的关键修正（为什么改）

1. **bbox 假阳性**：`getBBox()` 返回局部坐标，直接比 viewBox 导致 65 个假 P1。改用屏幕矩形判定；SVG 几何元素（path/circle/g/line）越界记 P2 并附尺寸截图；NaN 才 P1。
2. **SVG 文本告警假阳性**：SVG `<text>` 的 `scrollWidth>clientWidth` 是度量特性（`overflow:visible` 字形正常），46 条误判 P1 → 改 P2 并附截图（第 10 条要求）。
3. **14–21 站打不开关卡**：这些站未暴露 `window.__ops`，脚本停在首页导致 P0=7。改为真实点击 `button.station[data-id]` 打开、`#backBtn` 返回。
4. **console 跨站污染**：`cdp.events` 累积未清空，首站异常被计入后续所有站。每站开始清空事件数组。
5. **B 类 30 站 L1R3**：需先设 a=3,b=1 看负面积再点"交换"（读数对称回退），补 range-first 逻辑。
6. **B 类读数采集**：部分轮次读数在 chip/SVG text 而非 `.readouts`，扩展 `readouts()`。
7. **B 类精确值轮次**：32/34 站 4 个轮次需精确滑块值+指定 seg 组合，通用扫描难命中，补 `strict-recipes.json`。
8. **再来一次判定**：34 站 bacteria 关重开后目标数字仍 1000（未换数字）→ 真 P1，如实记录（冻结后不改站点）。

## 四、无法在冻结后修复的站点问题（如实记录，P1）

- **站 20 勾股定理**：`draw()` 运行时 JS 异常（695 行 `setAttribute`），console 捕获，记 P1。
- **站 34 bacteria**：「换个数字再来一次」重开后目标数字未变（1000→1000），记 P1。
- **26–29 站**：每关仅 1 轮（B1），按口径判 4 站 FAIL、整体 FAIL。

## 五、冻结前已入库的站点修复（见旧 CHANGELOG）

- 第 15/16 站窄热区修复：`padDraggables()` 为 `<line style=cursor:grab>` 补透明热区代理。hash 见 `frozen-manifest.json`。
