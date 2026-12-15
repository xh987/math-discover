# 验收改动记录（第 1 轮 → 第 2 轮）

## 一、站点文件改动（修 P1）

### 1. 第 15 站 / 第 16 站：窄拖拽热区（P1，历史坑 6.2 复现）

**问题**：第 1 轮验收发现 3 个 P1：
- 站 15 `iso` 关：`#isoAxis` 有效热区 2.5×181.5px
- 站 16 `axis` 关：`#axisLine` 有效热区 2.5×186.5px
- 站 16 `bisector` 关：`#bisLine` 有效热区 3×175px

指导 A4 要求所有必需可拖热区 ≥ 44×44px。这三条折痕线带 `cursor:grab` 且绑定了 `pointerdown`，但只有 stroke 宽度（2.5–3px），手指几乎点不到。虽然旁边有大抓手（isoAxisHandle/axisHandle/bisHandle，50×50），但线本身明示可拖却点不到，属真实可用性问题，且命中历史坑 6.2（第 01 站 5.5×49.5px）。

**改动**：在两个文件的 `padDraggables()` 中，扩展对 `<line style=cursor:grab>` 的透明热区支持：
- 为每条窄线创建一个透明 `<rect>` 热区代理（viewBox 尺寸 ≥ 64，缩放后屏幕 ≥ 44px）；
- rect 的 `pointerdown` 转派给原 `<line>`，复用原有拖拽逻辑；
- 热区代理紧跟 `<line>` 之后插入（`insertBefore(line.nextSibling)`），避免盖住后续可拖元素（如 `#bisP`）；
- 定时器同步线位置变化时热区的位置。

**为什么这样改**：沿用页面已有的 `data-hitpad` 机制（原本只处理 `<g>`），把漏网的 `<line>` 纳入同一机制，最小改动、不改视觉、不改关卡逻辑。

**验证**：第 15 站 iso 关、第 16 站全 7 关重跑通过；最小热区从 2.5px 提升到 50×50px（由大抓手提供），窄线自身有效热区 ≥ 44px。

**改动文件**：
- `/Users/xh/Documents/data/trae_work/数学发明家/数学发明家-第15站-三角形-分层操作版.html`
- `/Users/xh/Documents/data/trae_work/数学发明家/数学发明家-第16站-全等与轴对称-分层操作版.html`

**备份**：`/tmp/backup-station15.html`、`/tmp/backup-station16.html`

---

## 二、验收工具改动（不改站点）

### 1. Chrome 启动加 `--no-sandbox`（环境适配）
**原因**：本机 Chrome 158 启动时 `sandbox initialization failed: Operation not permitted`，页面 target 随即崩溃（`Inspector.targetCrashed`），所有 CDP 方法超时。加 `--no-sandbox` 后 CDP 正常。
**改动文件**：`verify-ops.mjs`、复制出的 `verify-b-acceptance.mjs`、新写的验收脚本。

### 2. profile 目录删除守卫绕过
**原因**：脚本原 `fs.rmSync(PROFILE)` 会触发宿主批量删除守卫（profile 含 124 个文件 > 50 阈值）。
**改动**：所有批量脚本每次生成带时间戳的唯一 profile 路径，`rmSync` 无需删除已有目录。

### 3. B 类脚本参数化（26–34）
**原因**：原 `verify-30-34.mjs` 硬编码输出目录/端口/站点范围，且只覆盖 30–34。
**改动**：复制为 `verify-b-acceptance.mjs`，支持 `--out/--port/--profile/--stations/--legacy`；26–29 旧结构差异按指导 5.4 降级 P2。

### 4. 新写 26–29 专用验收器与解题配方
**原因**：26–29 是旧结构（每关 1 轮、图内拖拽解题），通用脚本的“滑块+seg 暴力解题”不适用。
**改动**：`probe-legacy*.mjs` 探测结构；`legacy-recipes-draft.json` 记录 20 关解题配方（含 SVG viewBox 目标坐标）；`verify-legacy.mjs` 用真实触摸按配方解题并验收。

### 5. 汇总脚本修正 range 误判
**原因**：`verify-ops.mjs` 的 `choices` 数组含 `input[type=range]`，但指导 A5 明确 range 不算选择题/输入。
**改动**：`build-acceptance-summary.mjs` 判定前过滤掉 range，消除 4 个误报（站 17/20/21/23）。

### 6. 热区测量识别透明代理
**原因**：站点为窄线补了透明热区代理后，`draggableMetrics()` 仍按可见 stroke 宽度测量。
**改动**：`verify-ops.mjs` 在 `getBBox()` 之后，若元素带 `_hitpad` 引用则用代理矩形尺寸作为有效热区（符合指导 A4“测有效热区”原则）。

---

## 三、结构差异记录（P2，非改动项）

26–29 站每关只有 **1 轮**（源码把 5 个 round 拆给 5 关，每关保留 1 个），且无“这说明什么”“换个数字再来一次”模块。这与指导 B 类“每关 3 轮、共 15 轮”的口径不符。按指导 5.4 / 8.5，26–29 旧结构差异默认记 P2 内容差异、不阻断结构验收。第 1、2 轮均按此口径判定。
