# `sing-box-config-editor` — Agent 指南

- **红线 1**：提交被钩子拒了，照报错拆文件再提交。
- **红线 2**：写新函数、新规则前，先搜项目里有没有现成的。
- **定位**：`sing-box 1.11–1.15`（原版 + `reF1nd` / `xireiki` / `box4`）多端无损 JSONC 配置编辑器（React 19 + TypeScript + Go `cmd/sb-edit` + Node `server/` + KernelSU WebUI）。
- **文档路标**：
  - [HANDOFF.md](./HANDOFF.md)：双端运行现状、制品校验与回滚基线
  - [DESIGN.md](./DESIGN.md)：UI 视觉、布局、对比度与 `/de-slop` 规范
  - [docs/invariants.md](./docs/invariants.md)：跨端安全/工作区/NRPT/性能行为契约
  - [README.md](./README.md) / [package.json](./package.json)：功能与完整脚本入口

## 单一事实源（改动前先复用）
- 版本号：`package.json`（`v${version}`）
- 归档打包：`scripts/zip-utils.mjs`
- 策略排除表：`DEFAULT_EXCLUDE`（`src/core/presets.ts`）
- 端口/时长/HostPort/Base64/Userinfo 校验：`src/core/validators.ts`
- 体检与修复共享谓词：`src/core/analyzerPredicates.ts`
- DNS 引用路径：`src/core/dnsReferences.ts`；Tailscale 规则：`src/core/tailscaleOps.ts`
- Box4 与 Provider 头部解析：`src/core/box4Info.ts`、`src/core/providerSource.ts`
- IPv4 CGNAT 正则：`CGNAT8_RE`（`server/shell-values.mjs` 与 `src/adapters/ksuShell.ts` 镜像，静态测试校验一致）
- DNS 策略：`DNS_STRATEGIES`

## 构建与验证真坑
- 全新检出先 `npm ci`；Windows 命令行使用 `npm.cmd`。
- **顺序硬约束**：必须先 `npm run build` 生成 `dist/`，再跑 `go test` / `npm run build:go`（`embed_dist.go` 嵌入 `all:dist`，缺 `dist/` 会编译失败）。
- 发行打包直接用 `npm run package`（已含前端与 Go 构建）。
- `verify:browser` / `verify:perf` 需要本机 Edge 与最新 `dist-go/sing-box-edit.exe`；并发运行请设置各自独立的 `VERIFY_SCREENSHOT_DIR`。
- Windows 下 Go Shell 测试自动识别 Git Bash，默认勿设 `SBEDIT_TEST_SH`，并确认 0 SKIP；外部实机样本仅在对应文件缺失时单列 `SKIP`。

## 尚未完全静态拦截的特有坑
- **React 状态更新器内禁止嵌套 `setState`**；异步回调与 `useEffect` 须防卸载后写状态。
- 涉及跨端写入/激活/NRPT/备份改动前先读 [docs/invariants.md](./docs/invariants.md)；涉及界面改动前先读 [DESIGN.md](./DESIGN.md)。
- 自动化防线（勿绕过）：`.git/hooks/pre-commit`（单文件 ≤ 20,480 B + 无 BOM UTF-8 + 纯 LF）与 `server/test/repo-guards.test.mjs`。
