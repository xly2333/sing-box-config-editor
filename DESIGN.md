# `sing-box-config-editor` UI 设计规范（`DESIGN.md`）

> 定位：面向 sing-box 多端配置维护的工具台。视觉融合 **sing-box 原生面板（`:9999`）的暖灰层级、莫兰迪语义色、柔和圆角与单色主强调** 与 **Zashboard（`:9090`）的高密度紧凑排版**，并搭配统一 `1.75px` Lucide 线性图标。

## 色彩与层级
- **中性暖灰表面（对齐 `:9999` 原生面板）**：
  - 深色：侧栏/顶栏 `#181818` · 画布 `#1e1e1e` · 卡片 `#292929`（卡片亮于画布，辅以 `0 1px 2px` 轻阴影拉开层级，避免黑底套黑框）。
  - 浅色：侧栏/顶栏 `#f0f0f0` · 画布 `#fafafa` · 卡片 `#ffffff`。
  - 禁止背景径向光晕渐变、毛玻璃（`backdrop-filter`）、彩色霓虹发光与渐变按钮。
- **默认黑白单色主强调 + 4 色 Accent 切换**：
  - 默认（`default`）：暗色 `#ededed`（字 `#1a1a1a`）、亮色 `#1a1a1a`（字 `#ffffff`），耐看无视觉疲劳。
  - 可在顶栏一键循环切换强调色：`default`（单色） / `blue`（`#0a84ff`） / `sage`（`#7cb89e`） / `amber`（`#d3a45e`），持久化到 `localStorage.sb_accent`。
- **低饱和莫兰迪语义色**：正常 `#7cb89e`/`#3d8168`、警告 `#d3a45e`/`#a8742f`、危险 `#e3838f`/`#ab2b3f`、信息 `#8fb4d6`/`#4a7ba6`。列表内「删除」按钮静默中性描边，悬停才现淡红警示。

## 几何、密度与控件
- **柔和圆角 + 高密度间距**：卡片 `14px`（内边距 `14px 16px`）、按钮/输入框/导航项 `9px`、内嵌条目 `8px`、徽章全圆胶囊 `999px`（等宽数字 `tabular-nums`）。
- **原生凹槽分段切换**：`.subnav-bar` 与 `.segmented` 采用浅凹槽底 + 浮起卡片式选中滑块（`background: var(--bg-card); box-shadow: var(--shadow-pill)`）。
- **自定义下拉箭头**：`<select>` 统一使用内联 SVG 细箭头（`--select-arrow`）。

## 字号与图标
- **严格 4 档字号（全站最小 `12px`，基于 `16px` 根 `rem`）**：`--fs-xs: 12px`、`--fs-sm: 13px`、`--fs-base: 14px`、`--fs-lg: 15px`。
- **图标库**：统一使用 **`lucide-react`**（`strokeWidth={1.75}`，常规 `15px` / 紧凑 `13px`），严禁手画装饰 SVG 或在 UI 控件中混用装饰 Emoji（仅保留用户配置数据自带符号）。
