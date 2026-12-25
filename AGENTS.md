# `sing-box-config-editor` — Agent 简明指南

> **定位**：`sing-box 1.11–1.15`（官方原版 + `reF1nd / xireiki` / `box4`）多端无损 JSONC 配置编辑器（React 19 + Go `sb-edit` + Node 便携版 + KernelSU WebUI）。  
> **文档**：[`HANDOFF.md`](./HANDOFF.md) · [`DESIGN.md`](./DESIGN.md) · [`README.md`](./README.md) · [`README_EN.md`](./README_EN.md)。

## 必跑验证命令
```powershell
npm run typecheck
go test -v ./cmd/sb-edit
npm run verify
npm run build; npm run build:go; npm run verify:browser
npm run verify:perf
```

## 项目防重犯规则表

| 规则 | 由什么拦住 |
|---|---|
| 提交时遇到 `pre-commit` 钩子报单文件超 20 KB（约 5,000 token），把文件按职责拆开，绝不绕过钩子 | `.git/hooks/pre-commit`（单文件 ≤ 20,480 B 强门禁） |
| 动手写新函数、工具脚本或重复规则前，先搜仓库里有没有现成的（如 `package.json` 版本、`scripts/zip-utils.mjs`、`DEFAULT_EXCLUDE`、`CGNAT8_RE`、`DNS_STRATEGIES`） | 代码审查 + 单一事实源 |
| 交差前跑通类型、Go 单测、核心逻辑与真浏览器全流程并肉眼核对截图 | `npm run typecheck` + `go test ./cmd/sb-edit` + `npm run verify` + `npm run verify:browser` |
| 刷新状态或保存 `tproxy.conf` 不得静默清空未保存 `config.json` 草稿 | `scripts/verify-browser.mjs`（脏草稿存活断言） |
| 桌面端顶栏单行不遮挡侧边栏、模态框实色不透字、文字 ≥ 12px 且无溢出重叠、无渐变/毛玻璃 | `scripts/verify-browser-fixtures.mjs`（布局量测 + 自测 3 类故障 + `/de-slop` 断言） |
| 颜色只给主操作与状态：普通动作按钮用中性 `.btn`，单页彩色动作按钮 ≤ 3（`.btn-amber` 已删） | `scripts/verify-browser-fixtures.mjs`（`deslop-tinted-buttons` 断言） |
| 每屏只留一个页面级 `.btn-primary`（顶栏保存与弹窗确认除外）；「新增/添加」类按钮用中性 `.btn`；选中态用 `.segmented .active` | `scripts/verify-browser-deslop.mjs`（`deslop-primary-crowd`，含自测） |
| 按钮里不用 `+` / `✓` / `▸` 文字符号冒充图标，改用 Lucide `Plus` / `Check` / `ChevronRight` | `scripts/verify-browser-deslop.mjs`（`deslop-glyph-icon`，含自测） |
| 体检条目按 错误 → 警告 → 提示 排序，超 5 条折叠 | `scripts/verify-browser-deslop.mjs`（`issue-order`）+ `verify-browser.mjs`（折叠/展开断言） |
| 有文字的按钮任何宽度都要显示文字，不准缩成纯图标（用户看图标认不出功能） | `scripts/verify-browser-fixtures.mjs`（`button-label-hidden` 断言） |
| 体检条目在 390px 下图标不独占一行、「一键修复」不换到标题下方 | `scripts/verify-browser-fixtures.mjs`（`issue-icon-orphan` / `issue-button-wrapped` 断言） |
| 首屏预算：移动端（4×CPU + Fast 3G）LCP ≤ 2.5s。首屏不引入转换器/预设等重模块（用动态 `import()`）、不加串行 API（`index.html` 已提前发出 env + config 请求）、不恢复 `core-engine` 手动分包 | `npm run verify:perf` + `go test`（`TestServeStaticGzipsTextAssets`） |
| 撤销/重做使用原子单状态对象，禁止在 `setState` 更新器内嵌套调其他 `setState` | `scripts/verify-browser.mjs`（单步 Undo/Redo 回归断言） |
| 落盘统一无 BOM UTF-8 + 纯 LF，且 `source_*.bak` 载入主配置前须经弹窗确认 | `scripts/verify.mjs` + `cmd/sb-edit/sbedit_test.go` + `scripts/verify-browser.mjs` |
| 禁止原生 `window.confirm/prompt`（Android WebView 会静默吞弹窗），危险确认窗禁止回车误触 | `scripts/verify-browser.mjs`（零原生弹窗 + 危险弹窗回车拦截断言） |
