# `sing-box-config-editor` — Agent 简明指南

> **定位**：`sing-box 1.11–1.15`（官方原版 + `reF1nd / xireiki` / `box4`）多端无损 JSONC 配置编辑器（React 19 + Go `sb-edit` + Node 便携版 + KernelSU WebUI）。  
> **文档**：[`HANDOFF.md`](./HANDOFF.md) · [`DESIGN.md`](./DESIGN.md) · [`README.md`](./README.md) · [`README_EN.md`](./README_EN.md)。

## 必跑验证命令

全新检出先用 `npm ci` 安装依赖，再执行下列命令。**先 `npm run build`，再跑 `go test`**。`embed_dist.go` 通过 `//go:embed all:dist` 嵌入前端，缺少 `dist/` 会导致编译失败（D-P2-01）。

```powershell
npm run typecheck
npm run build
go test -count=1 -v ./cmd/sb-edit
npm run verify
npm run build:go
npm run verify:browser
npm run verify:perf
```

验收发行包时，在类型检查后运行 `npm run package`，它已包含前端及 Go 构建，可省去上面的两次单独构建。Windows 使用 `npm.cmd`，浏览器与性能测试需要 Edge 和最新的 `dist-go/sing-box-edit.exe`。

## 项目防重犯规则表

| 规则 | 验证入口 |
|---|---|
| 受控源码、脚本和文档使用无 BOM UTF-8、纯 LF。单文件 ≤ 20,480 B，超限按职责拆分，禁止绕过钩子 | `.git/hooks/pre-commit` 与字节扫描 |
| 新增逻辑前先查现有实现，复用 `package.json` 版本、`scripts/zip-utils.mjs`、`DEFAULT_EXCLUDE`、`CGNAT8_RE`、`DNS_STRATEGIES` | 代码审查 |
| 交付前完成类型、Go、核心、浏览器与性能验证，核对截图。并发任务各设 `VERIFY_SCREENSHOT_DIR` | 上述命令与 `scripts/verify-browser.mjs` |
| Windows 的 Go Shell 测试自动识别 Git Bash 并探测 `mkdir` 等工具。默认不设 `SBEDIT_TEST_SH`，检查日志无跳过 | `audit_bundle_regression_test.go`、`audit_shell_test.go` |
| `npm run verify` 统一运行 283 项正式测试，并对 Go、Node、TypeScript 做三端订阅差分（Clash、SS、Xray、SIP008）。外部实机样本单列 `SKIP` | `scripts/verify.mjs`、`verify-sub.mjs`、`verify-editor.mjs` |
| Windows 恢复仅删除工作区精确标记，以及根域且全部 DNS 属于当前 TUN 的旧标记。受保护 DNS 始终排除在旧标记迁移之外 | `nrpt_windows_test.go`、`server/test/service.test.mjs`、`server/recover-nrpt.ps1` |
| MagicDNS 修复复用检测条件和实际直连标签，广告放行检查覆盖 DNS 与路由，未引用 Provider 只使用已解析的伴生信息 | `src/core/__tests__/environment.test.mjs`、`w2aWorkspace.test.mjs` |
| 写入携带发起时的 `expectedWorkDir`。跨工作区冲突返回 409，拒绝迟到响应。伴生文件读取或解析失败时禁止覆写 | `audit_io_test.go`、`server/test/http.test.mjs`、`w2aWorkspace.test.mjs`、`w2bFaults.test.mjs` |
| Go 与 Node 的文件读取返回实际 `workDir`，含 404 与 413。首屏与伴生读取错配时锁写并重读一次，重读必须确认来源，持续错配保留草稿并锁写 | `TestReadWorkspaceSnapshot`、`http.test.mjs`、`workspaceOrigin.test.mjs`、`verify-browser-regression.mjs` 的 ASB-04 |
| 缺失 `/assets/*` 与明确静态后缀资源返回非 HTML 的 404，前端路由仍回退首页 | `TestMissingStaticResources`、`http.test.mjs` 的 ASB-06 |
| 环境与后备配置列表只接受字符串数组，顶栏单独隔离渲染异常。分析、体检、伴生加载合并两种 Provider 字段，编辑优先选非空原字段 | `workspaceOrigin.test.mjs` 的 ASB-07、ASB-08 |
| 严格备份，覆盖前独占创建，失败即中止。核对本次新增备份及原始字节。载入 `source_*.bak` 前必须确认 | `audit_io_test.go`、`verify-browser-safety.mjs`、`verify-browser-flows.mjs` |
| 激活方案遇跳过预检（409、`skipped`、`needsConfirm`）需二次确认，才可带 `forceSkipCheck: true` 重试。工作目录冲突不可强制重试 | `verify-browser-regression.mjs`、`verify-browser-safety.mjs` |
| 刷新状态、保存 `tproxy.conf`、取消切换目录均保留未保存草稿。撤销与重做共用原子状态，更新器内禁止嵌套 `setState` | `verify-browser-flows.mjs`、`verify-browser-safety.mjs` |
| 禁用原生 `window.confirm/prompt`。焦点在弹窗内循环，危险确认即使已聚焦也要拦截 Enter | `w2aInteractions.test.mjs`、`w2bComponents.test.mjs`、`verify-browser-safety.mjs` |
| 桌面顶栏单行且不遮挡侧栏，弹窗实色，文字 ≥ 12px，无重叠、溢出、渐变或毛玻璃 | `verify-browser-fixtures.mjs` 布局故障自测 3/3、`w2cContrast.test.mjs` |
| WCAG AA 对比度 ≥ 4.5:1。4 种强调色 × 深浅主题均检查主按钮、卡片正文及源码行号，键盘焦点轮廓可见 | `w2cContrast.test.mjs`、`verify-browser-deslop.mjs` 的 `deslop-contrast` |
| 每屏最多一个页面级 `.btn-primary`，顶栏保存与弹窗确认除外。新增用中性 `.btn`，选中用 `.segmented .active`，彩色动作按钮 ≤ 3 | `deslop-primary-crowd`、`deslop-tinted-buttons` |
| 按钮用 Lucide `Plus`、`Check`、`ChevronRight`，禁用文字符号冒充图标。任何宽度保留按钮文字 | `verify-browser-deslop.mjs` 的 `deslop-glyph-icon`、`button-label-hidden` |
| 体检按错误 → 警告 → 提示排序，超 5 条折叠。390px 下图标贴首行，「一键修复」不换行 | `issue-order`、`issue-icon-orphan`、`issue-button-wrapped` 与折叠实测 |
| `npm run verify:browser` 先跑 13 项回归，再跑 16 个真实场景。`/de-slop` 注入多主按钮、字符图标、体检乱序及低对比度 | `verify-browser-regression.mjs`、`verify-browser.mjs`、`verify-browser-deslop.mjs` 自测 4/4 |
| 桌面复用走 `/api/env?probe=identity`，只返回 `adapter/backend/version/workDir`，跳过内核版本与进程扫描。四项必须匹配，拒绝跳转、相对路径与异目录。慢响应超过 1 秒仍能复用，首屏环境预取超过 2 秒不重复扫描 | `launcher_test.go`、`verify-browser-regression.mjs` 的 slow Windows env |
| 动态端口启动，操作前核对 `adapter/backend/workDir/version`。初始化或关闭失败也须回收沙盒并等待子进程退出，零进程泄漏 | `verify-browser-sandbox.mjs`、`verify-browser-regression.mjs` |
| 每轮须有 LCP 条目，LCP、FCP 与内容时间均有限且 > 0。默认三轮中位数，桌面 ≤ 1,200 ms，移动端（4× CPU、Fast 3G）≤ 2,500 ms，预算适用于 LCP 与内容时间 | `npm run verify:perf`、`verify-perf-guards.mjs` |
| 首屏并发预取环境和配置，转换器与预设动态导入，不加串行 API，不恢复 `core-engine` 手动分包 | `verify:perf`、`TestServeStaticGzipsTextAssets` |
| 发行前核对 Go 输入及产物摘要、KSU 版本与版本码、五个发行包的 SHA-256，便携包排除 `server/test/` | `build-go.mjs`、`build-ksu.mjs`、`build-release.mjs`、`SHA256SUMS.txt` |
