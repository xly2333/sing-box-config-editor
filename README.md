# sing-box 通用无损配置修改器（Windows + Android Root `box4` + 浏览器离线多端版）

**[中文](README.md) | [English](README_EN.md)**

专为 **`sing-box 1.11 – 1.15`（官方原版 + `reF1nd / xireiki` 扩展流派）** 打造的无损 JSONC 配置修改器与多格式转换引擎。内置 **`sb-edit` 单文件 Go 双架构服务（端口 `9099`）**，一套纯离线引擎同时覆盖 **Android Root 免模块伴生服务**、**Windows 单文件免 Node 桌面版**、**KernelSU WebUI 模块** 以及 **纯浏览器离线工作区**。

## 三端口布局（仅本机回环，零鉴权弹窗）

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box 原生 API 面板
- `http://127.0.0.1:9099` — **`sb-edit` 配置修改器**（支持 PWA「添加到主屏幕」作为独立全屏 App）

## 核心特性（`v1.3.0`）

- **无损 JSONC 编辑 + 多配置文件切换**：基于 `jsonc-parser` AST 局部补丁，完整保留中文 `//` 注释与原缩进；顶栏支持直接切换工作目录下多个配置文件（如 `config.json`、`config.json23`、`configs/*.json`）或另存新配置。
- **全格式一键导入 & 浏览器直解 `box.zip`（v1.3.0）**：支持直接导入原生 `sing-box` JSONC、**Clash / Mihomo `.yaml`**、**Xray `.json`**、Base64 订阅、多行分享链接，或整包导入手机 **`box.zip`**（纯前端零依赖解包主配置、`source/*.json` 规则集/订阅快照与虚拟 `box4` 体检上下文）。
- **官方内联节点（`outbounds`）+ `providers` 双流派通吃（v1.3.0）**：既支持 `reF1nd / xireiki` 的 `providers` / `outbound_providers` 订阅管理，也支持官方原版 `outbounds` 内联代理节点可视化搜索、参数编辑（Reality / uTLS / Hysteria2 端口跳跃与混淆 / AnyTLS / WireGuard）及引用自动清理。
- **10 项深度体检与一键无损修复（v1.3.0）**：自动识别并一键修复 FakeIP 路由顺序抢跑、广告规则置后失效、国内 `cn` 走 `doh.pub` 429 限流、全局测速组漏配官网/流量提示节点 `exclude`、免密 API 全网卡暴露、1.11–1.14 废弃字段迁移，以及 **`ebpf-in` 与 `box.tproxy` (`PROXY_MODE=0`) 双重劫持冲突**。
- **Android `box4` (`tproxy.conf`) 底层模式面板（v1.3.0）**：可视化切换 `PROXY_MODE`（`0/1` TPROXY、`2` REDIRECT、`3` Core 核心接管——切 `3` 前自动执行 `box.tproxy stop` 清空残余 iptables 链）、`PROXY_IPV6`、`BLOCK_QUIC` 与分应用代理黑白名单。
- **本地规则集无损热生效（v1/v2/v3）**：可视化编辑 `domain_suffix / domain / domain_keyword / domain_regex / ip_cidr / port / package_name / process_name`，自动按维度分离规则项避免误触发 `AND` 组合，无损保留复合逻辑规则；支持一键批量切换远程规则集镜像与 `http_client` / `download_detour` 下载通道。
- **全栈 DNS & 路由模拟器**：支持 TCP/UDP 协议栈、IPv4/IPv6 CIDR、端口与 Android 应用包名完整分流轨迹推演。
- **真内核预检 + 生死隔离救网**：保存前自动执行 `sing-box check` 并备份至 `.editor-backups/`；内置 **「紧急恢复网络」** 一键撤回透明代理 / Windows NRPT 恢复直连。

---

## 下载与使用（Releases）

| 发行包 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v1.3.0.zip` | **Android Root（box4 / KernelSU / Magisk / APatch）** | **推荐**：单文件 Go 二进制（免刷模块、免重启），含 `ctl.sh` 与 `install.sh` 一键安装并配置开机自启 |
| `sing-box-edit-windows-amd64-v1.3.0.exe` | **Windows 桌面端（64 位）** | **推荐**：单文件零依赖（无需 Node.js），双击无黑窗自动打开 `http://127.0.0.1:9099` |
| `sing-box-edit-ksu-v1.3.0.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | 纯静态 WebUI 模块，零后台进程 |
| `sing-box-edit-portable-v1.3.0.zip` | Linux / macOS / Node.js 桌面 | 便携版（需 Node.js 18+） |
| `sing-box-edit-web-static-v1.3.0.zip` | 任意浏览器 / 静态托管 | 纯离线静态页面，支持导入/转换各类配置与 `box.zip` |

### Android Root 免模块一键安装
1. 解压 `sb-edit-android-arm64-v1.3.0.zip` 到手机任意目录（如 `/sdcard/Download/sb-edit`）；
2. 在 Root 终端执行：
   ```sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ```
3. 手机浏览器直接打开 **`http://127.0.0.1:9099`**。

### Windows 桌面使用
- 将 `sing-box-edit-windows-amd64-v1.3.0.exe` 放进你的 `sing-box` 目录，双击即可无黑窗启动并打开 `http://127.0.0.1:9099`。

---

## 从源码构建与校验

```bash
npm install
npm run typecheck
go test -v ./cmd/sb-edit
npm run verify
npm run package
```
