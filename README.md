# sing-box 配置修改器（Windows + Android Root `box4` 多端版）

专为 `sing-box 1.14 / 1.15-xireiki (reF1nd)` 打造的无损 JSONC 配置修改器。自 **`v1.2.0`** 起新增 **`sb-edit` 单文件 Go 伴生服务（端口 `9099`）**，一套纯离线前端引擎同时覆盖 **Android Root 免模块伴生服务**、**Windows 单文件免 Node 桌面版**、**KernelSU WebUI 模块** 以及 **纯浏览器离线模式**。

## 三端口布局（仅本机回环，零鉴权弹窗）

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box 原生 API 面板
- `http://127.0.0.1:9099` — **`sb-edit` 配置修改器**（支持 PWA「添加到主屏幕」作为独立全屏 App）

## 核心特性

- **无损 JSONC 编辑**：基于 `jsonc-parser` AST 局部补丁，完整保留中文 `//` 注释与原格式。
- **真内核预检 + 原子备份回滚**：保存 `config.json` 与启停前自动执行 `sing-box check -D <workDir> -c <tmp>`；落盘自动保留原文件属主（如 `root:net_admin`）与权限，并备份至 `.editor-backups/`。
- **生死隔离与一键救网**：`sb-edit` 独立 PID 且命名避开 `sing-box` 关键字，内核崩溃或写坏配置时修改器仍可随时打开；总览页内置 **「紧急恢复网络」** 按钮（Android 撤回 `box.tproxy`/`box.iptables` + 停内核，Windows 清理 NRPT + 停内核）。
- **本地规则集热生效**：可视化维护 `source/{proxy,direct,block}.json`，修改即生效、无需重启。
- **订阅与正则实时预览**：解析 `providers` 缓存流量与到期头；支持 `hysteria2://` / `vless://` / `anytls://` / `trojan://` 一键导入；兼容 Go `(?i)` 正则实时预览命中结果。
- **通用订阅拉取与格式转换（v1.2.0）**：内置 `POST /api/sub/fetch`，一键添加/立即更新远程订阅并自动挂载到策略组，自动兼容 sing-box JSON / Clash YAML / Base64 / 多行分享链接（`hysteria2 / vless / vmess / ss / trojan / anytls / tuic`），支持多行/Base64 批量导入与参数可视化编辑。
- **多配置方案管理（Profiles，v1.2.0）**：支持另存当前配置为方案、重命名、删除、一键切换（切换前强制 `sing-box check` 并自动备份原配置）。
- **主路由规则编排 & Tailscale/eBPF 专项管理（v1.2.0）**：支持 `route.rules` 可视化增删与上下排序（保留注释）；支持 Tailscale 端点与 Android `ebpf-in` `bypass_exclude` 联动配置，自动检测并一键拆分修复 `box4` `tproxy.conf` `100.0.0.0/8` CGNAT 绕过冲突。
- **双主题毛玻璃界面（v1.2.0）**：全新深色/浅色双主题切换、毛玻璃顶栏/底栏与日志关键词检索。
- **自动兼容 `box4` 全系列**：自动探测 `settings.ini`、`scripts/box.config`、`scripts/tproxy.conf` 以及 `box.tproxy`（`start/stop`）与 `box.iptables`（`enable/disable`）。

---

## 下载与使用（Releases）

| 发行包 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v*.zip` | **Android Root（box4 / KernelSU / Magisk / APatch）** | **推荐**：单文件 Go 二进制（免刷模块、免重启），含 `ctl.sh` 与 `install.sh` 一键安装并配置 `/data/adb/service.d/99-sb-edit.sh` |
| `sing-box-edit-windows-amd64-v*.exe` | **Windows 桌面端（64 位）** | **推荐**：单文件零依赖（无需 Node.js），双击无黑窗自动打开 `http://127.0.0.1:9099` |
| `sing-box-edit-ksu-v*.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | 传统纯静态 WebUI 模块（约 103 KB），零后台进程 |
| `sing-box-edit-portable-v*.zip` | Linux / macOS / Node.js 桌面 | 便携版（需 Node.js 18+） |
| `sing-box-edit-web-static-v*.zip` | 任意浏览器 / 静态托管 | 纯离线静态页面，支持导入/导出 `config.json` |

### Android Root 免模块一键安装（`v1.2.0` 推荐）
1. 下载 `sb-edit-android-arm64-v1.2.0.zip` 并解压到手机任意目录（如 `/sdcard/Download/sb-edit`）；
2. 在 Root 终端执行：
   ``sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ``
3. 手机浏览器直接打开 **`http://127.0.0.1:9099`**，菜单选择「添加到主屏幕」即可作为独立全屏 App 使用。
4. 日常控制：`sh /data/adb/box/sbedit/ctl.sh {start|stop|restart|status|enable-boot|disable-boot|uninstall}`。

### Windows 桌面使用
- 直接将 `sing-box-edit-windows-amd64-v1.2.0.exe` 放进你的 `sing-box` 目录（或任意目录），**双击即可无黑窗启动并打开 `http://127.0.0.1:9099`**。
- 命令行可指定参数：`sing-box-edit.exe --dir "C:\path\to\sing-box" --port 9099 --no-open`。

---

## 从源码构建

``bash
npm install
npm run typecheck
npm run build
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist-go/sb-edit-android-arm64 ./cmd/sb-edit
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w -H=windowsgui" -o dist-go/sing-box-edit.exe ./cmd/sb-edit
node scripts/build-ksu.mjs && node scripts/build-release.mjs
``
