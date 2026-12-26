# sing-box 通用无损配置修改器（Windows + Android Root `box4` + 浏览器离线多端版）

**[中文](README.md) | [English](README_EN.md)**

专为 **`sing-box 1.11 – 1.15`（官方原版 + `reF1nd / xireiki` 扩展流派）** 打造的无损 JSONC 配置修改器与多格式转换引擎。内置 **`sb-edit` 单文件 Go 双架构服务（端口 `9099`）**，一套纯离线引擎同时覆盖 **Android Root 免模块伴生服务**、**Windows 单文件免 Node 桌面版**、**KernelSU WebUI 模块** 以及 **纯浏览器离线工作区**。

## 三端口布局（仅本机回环，零鉴权弹窗）

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box 原生 API 面板
- `http://127.0.0.1:9099` — **`sb-edit` 配置修改器**（支持 PWA「添加到主屏幕」作为独立全屏 App）

## v1.8.1 亮点

- **快速核对实例**。Windows 启动器先核对适配器、后端、版本与工作目录，避免打开其他目录的编辑器。身份探测跳过内核版本查询和进程扫描。
- **保护草稿和磁盘文件**。前端和后端核对工作目录，丢弃切换前发出的迟到响应。覆盖前强制备份，备份失败即中止。激活方案时若跳过内核预检，需再次确认。
- **无损 JSONC 与三端转换**。移动数组项或修改字段时保留注释和缩进。Go、Node 与 TypeScript 用同一组 Clash、SS、Xray、SIP008 样本比对转换结果，解析失败时保留旧订阅快照。
- **可读性与键盘操作**。四种强调色在深浅两套主题下，主按钮、卡片正文和源码行号均须达到 WCAG AA 4.5:1。`/de-slop` 规范限制每屏一个页面级主按钮，统一使用 Lucide 图标，弹窗内可用键盘循环切换焦点。
- **自动化测试**。核心与浏览器回归测试覆盖配置编辑、服务管理和工作目录切换。故障注入检查会拦截低对比度、无效性能样本、错误服务实例和缺失的备份。

## 核心功能

- **配置编辑**。切换 `config.json`、`config.json23`、`configs/*.json` 等文件，支持另存、撤销与重做、未保存提醒。用树编辑任意 JSONC 字段，或在源码页搜索、跳行、缩进和定位语法错误。写入统一使用无 BOM UTF-8 和 LF。
- **导入与导出**。拖入 sing-box JSONC、Clash / Mihomo YAML、Xray JSON、订阅或分享链接。浏览器可直接解包 `box.zip`，读取主配置、规则集与订阅快照。支持节点模板、批量重命名、地区分组、链式代理和分享导出。
- **订阅与策略组**。支持官方 `outbounds` 内联节点及扩展版 `providers` / `outbound_providers`。远程拉取或读取本地文件，双向挂载策略组，切换 `urltest` / `selector`，同步更新引用。
- **DNS 与分流**。编排 DNS 和路由规则，管理 Hosts、FakeIP、入站与远程规则集。转换 Surge / Clash / QX / AdGuard 规则，编辑本地规则集并保留复合条件。按域名、CIDR、协议、端口或应用包名模拟 DNS 与路由匹配。
- **体检与恢复**。检查规则顺序、双重劫持、API 监听范围及旧字段迁移。可用时调用 `sing-box check`，从 `.editor-backups/` 恢复配置，紧急情况下撤回透明代理或 Windows NRPT 规则。
- **Android box4**。编辑 `tproxy.conf` 的代理模式、IPv6、QUIC 与分应用名单。切到 Core 模式前先清理透明代理链。支持配置 eBPF 旁路和通过 `ctl.sh` 暂存升级。

## 下载与使用（Releases）

| 发行包 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v1.8.1.zip` | **Android Root（box4 / KernelSU / Magisk / APatch）** | **推荐**：单文件 Go 二进制（免刷模块、免重启），含 `ctl.sh` 与 `install.sh` 一键安装并配置开机自启 |
| `sing-box-edit-windows-amd64-v1.8.1.exe` | **Windows 桌面端（64 位）** | **推荐**：单文件零依赖（无需 Node.js），双击无黑窗自动打开 `http://127.0.0.1:9099` |
| `sing-box-edit-ksu-v1.8.1.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | 纯静态 WebUI 模块，零后台进程 |
| `sing-box-edit-portable-v1.8.1.zip` | Linux / macOS / Node.js 桌面 | 便携版（需 Node.js 18+） |
| `sing-box-edit-web-static-v1.8.1.zip` | 任意浏览器 / 静态托管 | 纯离线静态页面，支持导入/转换各类配置与 `box.zip` |

下载后请用同一版本的 `SHA256SUMS.txt` 校验文件。

### Android Root 免模块一键安装
1. 解压 `sb-edit-android-arm64-v1.8.1.zip` 到手机任意目录（如 `/sdcard/Download/sb-edit`）；
2. 在 Root 终端执行：
   ```sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ```
3. 手机浏览器直接打开 **`http://127.0.0.1:9099`**。

### Windows 桌面使用
- 将 `sing-box-edit-windows-amd64-v1.8.1.exe` 放进你的 `sing-box` 目录，双击即可无黑窗启动并打开 `http://127.0.0.1:9099`。

---

## 从源码构建与校验

建议使用 Node.js 24、Go 1.23+、OpenSSL 和 Microsoft Edge。Windows 安装 Git for Windows，Go 测试会自动查找 Git Bash。PowerShell 可用 `npm.cmd` 运行以下 npm 命令。

全新检出后先 `npm run build` 生成 `dist/`，再跑 `go test`。Go 服务会嵌入前端资源。浏览器验证还需要最新的 Go 二进制。

```powershell
npm ci
npm run typecheck
npm run build
go test -count=1 -v ./cmd/sb-edit
npm run verify
npm run build:go
npm run verify:browser
npm run verify:perf
```

制作发行包时，在类型检查后运行 `npm run package`，可替代上面的 `npm run build` 和 `npm run build:go`。五种发行包和校验清单位于 `dist-release/`，随后按原顺序运行各项测试。
