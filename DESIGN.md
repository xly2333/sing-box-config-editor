# `sing-box-config-editor` UI 设计规范（`DESIGN.md`）

> 定位：面向 sing-box 多端配置维护的工具台。视觉融合 **sing-box 原生面板（`:9999`）的暖灰层级、莫兰迪语义色、柔和圆角与单色主强调** 与 **Zashboard（`:9090`）的高密度紧凑排版**，并搭配统一 `1.75px` Lucide 线性图标。

## 色彩与层级
- **中性暖灰表面（对齐 `:9999` 原生面板）**：
  - 深色：侧栏/顶栏 `#181818` · 画布 `#1e1e1e` · 卡片 `#292929`（卡片亮于画布，辅以 `0 1px 2px` 轻阴影拉开层级，避免黑底套黑框）。
  - 浅色：侧栏/顶栏 `#f0f0f0` · 画布 `#fafafa` · 卡片 `#ffffff`。
  - 禁止背景径向光晕渐变、毛玻璃（`backdrop-filter`）、彩色霓虹发光与渐变按钮。
- **强调色**按 `default`、`blue`、`sage`、`amber` 循环切换，保存在 `localStorage.sb_accent`。配色取自 `src/styles.css`，主按钮用 `--primary` 作底、`--on-primary` 作字色，链接和焦点轮廓用 `--primary-fg`。
- **状态色**使用 `--emerald`、`--amber`、`--rose`、`--info` 表示正常、警告、危险和信息。列表删除按钮平时中性描边，悬停才显示警示色。

## 对比度与键盘操作
- **WCAG AA** 要求全站 4 种强调色 × 深浅 2 种主题的普通文字对比度均 ≥ 4.5:1。主按钮含悬停态，卡片正文、状态文字、占位符及源码与 Diff 行号同样达标。半透明背景先叠色再计算亮度。源码行号用 `--diff-num-fg` 配 `--bg-gutter`。
- **键盘焦点**统一使用 `:focus-visible` 和 `2px solid var(--primary-fg)` 轮廓，默认外偏移 `2px`。源码区向内偏移以免裁切，滚动后不得被顶栏或底栏遮挡。
- **弹窗**使用 `role="dialog" aria-modal="true"`，通过 `aria-labelledby` 或 `aria-label` 命名。打开时移入焦点，危险确认默认聚焦「取消」，即使确认按钮已聚焦也拦截 Enter。Tab / Shift+Tab 在窗内循环，Esc 取消，关闭后恢复触发控件焦点。
- **回归检查**由 `w2cContrast.test.mjs` 核算八组配色并检查轮廓规则，`verify-browser-deslop.mjs` 的 `deslop-contrast` 实测渲染对比度。`w2aInteractions.test.mjs`、`w2bComponents.test.mjs` 和 `verify-browser-safety.mjs` 验证焦点与键盘交互。

## 几何、密度与控件
- **柔和圆角 + 高密度间距**：卡片 `14px`（内边距 `14px 16px`）、按钮/输入框/导航项 `9px`、内嵌条目 `8px`、徽章全圆胶囊 `999px`（等宽数字 `tabular-nums`）。
- **原生凹槽分段切换**：`.subnav-bar` 与 `.segmented` 采用浅凹槽底 + 浮起卡片式选中滑块（`background: var(--bg-card); box-shadow: var(--shadow-pill)`）。
- **自定义下拉箭头**：`<select>` 统一使用内联 SVG 细箭头（`--select-arrow`）。
- **卡片只有一层**：卡内的 `.stat-box / .sub-card / .rule-row / .switch-row / .issue-item` 只用 `--bg-input` 底色区分、不加描边；只有「内层块里再套内层块」时才补 `1px var(--border)` 细线。原因：框套框是最典型的 AI 味，分组先靠留白和底色。
- **颜色只给主操作和状态**：每屏只保留一个页面级 `.btn-primary`（顶栏「保存」与弹窗确认不计）：总览「重启应用配置」、分流「添加并生效」、节点订阅「解析并导入节点」、特性「保存 tproxy.conf 设置」、源码「运行 sing-box check」；所有「新增/添加」类按钮一律中性 `.btn`。「当前选中哪一项」（策略组切换、IPv6 模式）用 `.segmented` + `.active`，不用 `.btn-primary`。`.btn-danger-solid` 只用于危险确认弹窗与「停止服务」；`.btn-emerald` 只表达「已安装/已启用」状态。原因：整列白/彩色按钮会淹没真正重要的那个。由 `verify-browser-fixtures.mjs` 的 `deslop-tinted-buttons` 与 `verify-browser-deslop.mjs` 的 `deslop-primary-crowd` 拦住。
- **图标不用文字符号充当**：按钮里不写 `+ 添加`、`✓ `、`▸/▾`，改用 Lucide `Plus` / `Check` / `ChevronRight`。由 `deslop-glyph-icon` 拦住。
- **体检列表按严重度排序并折叠**：错误 → 警告 → 提示；超过 5 条时折叠为「显示其余 N 条」，保证运行日志卡片一屏可达。由 `issue-order` 与 `verify-browser.mjs` 折叠/展开断言拦住。
- **状态只说一遍**：体检条目以左侧 3px 语义色条 + 同色小图标表达严重度，不再叠加「警告/提示」胶囊徽章；卡头已有错误/警告计数。条目行不换行：图标贴着标题首行，「一键修复」始终在标题右侧（390px 下也不掉到第二行）。顶栏已显示「未保存」时，页面内不再重复未保存徽章。
- **按钮保留文字说明**：有文字的按钮在任何宽度下都不能缩成纯图标（移动端顶栏宁可多折一行）；移动端（≤ 740px）只隐藏版本徽章。原因：用户明确表示光看图标不知道按钮是干什么的（2026-12-25 纠正）。例外：顶栏「撤销 / 重做 / 强调色圆点 / 深浅主题 / 中英切换」保持纯图标，不加文字（用户确认这几个看图标就懂）。

## 字号与图标
- **严格 4 档字号（全站最小 `12px`，基于 `16px` 根 `rem`）**：`--fs-xs: 12px`、`--fs-sm: 13px`、`--fs-base: 14px`、`--fs-lg: 15px`。
- **图标库**：统一使用 **`lucide-react`**（`strokeWidth={1.75}`，常规 `15px` / 紧凑 `13px`），严禁手画装饰 SVG 或在 UI 控件中混用装饰 Emoji（仅保留用户配置数据自带符号）。
