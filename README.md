# sing-box 通用无损配置修改器（Windows + Android Root `box4` + 浏览器离线多端版）

**[中文](README.md) | [English](README_EN.md)**

专为 **`sing-box 1.11 – 1.15`（官方原版 + `reF1nd / xireiki` 扩展流派）** 打造的无损 JSONC 配置修改器与多格式转换引擎。内置 **`sb-edit` 单文件 Go 双架构服务（端口 `9099`）**，一套纯离线引擎同时覆盖 **Android Root 免模块伴生服务**、**Windows 单文件免 Node 桌面版**、**KernelSU WebUI 模块** 以及 **纯浏览器离线工作区**。

## 三端口布局（仅本机回环，零鉴权弹窗）

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box 原生 API 面板
- `http://127.0.0.1:9099` — **`sb-edit` 配置修改器**（支持 PWA「添加到主屏幕」作为独立全屏 App）

## 核心特性（`v1.7.4`）

- **去 AI 味极简收口与首屏 LCP 性能提速（v1.7.4）**：卡内块去描边留底色、普通动作按钮收敛为中性色（颜色专留主按钮/危险确认/状态）、体检条目去重复徽章并收紧移动端单行对齐，同时保留全部按钮文字说明；`index.html` 预热并发拉取 `/api/env` 与 `config.json`、总览优先首屏渲染、按需懒加载转换/预设模块并启用 Go/Node 静态资源 gzip 压缩（模拟移动 4×CPU + Fast 3G 首屏 LCP 从 7.65s 降至 2.27s），新增 `npm run verify:perf` 与多项布局防回归断言。

- **原生面板 + Zashboard 融合视觉与 Lucide 图标体系（v1.7.3）**：对齐 sing-box 原生面板（`:9999`）中性暖灰表面（`#181818 / #1e1e1e / #292929` 与浅色 `#f0f0f0 / #fafafa / #ffffff`）、低饱和莫兰迪语义色、柔和圆角及黑白单色默认主强调，顶栏新增 4 套 Accent 强调色循环切换（单色 / 海蓝 / 鼠尾草 / 琥珀）；融合 Zashboard 紧凑信息密度、凹槽浮起分段滑块与移动端底部 Dock，全站接入 `lucide-react`（1.75px 线性图标）。

- **全栈审计加固、模块瘦身与极简工具台重设计（v1.7.2）**：全栈重构 UI 视觉体系（中性石墨灰暗色 / 扁平浅灰亮色、收敛噪点与渐变、落地 `DESIGN.md` 设计规范）；Go / Node / 前端核心模块全面按职责解耦并加入 20 KB 单文件门禁与真实浏览器布局测量 E2E 套件；修复内联节点批量重命名策略组引用断链、入站逗号输入吞尾逗号、危险弹窗回车误触、刷新/保存 `tproxy.conf` 覆盖未保存草稿及 390px 移动端底部导航换行问题。

- **eBPF 国内双栈内核旁路、防误杀白名单与免忙锁热升级（v1.7.1）**：新增 `ebpf-in` `local.bypass_rule_set: ["cnip"]` / `local.dns_mode` / `local.ipv6` 可视化配置与体检修复（根治纯 IPv4 Wi-Fi 下微信等国内双栈应用 IPv6 无法 0ms `ENETUNREACH` 秒回落 IPv4 与 UDP 443/8000 转圈问题）；新增「本地 `direct` 白名单前置到 `geosite-category-ads-all` 之前」一键修复（防止远程广告集误杀微信 HTTPDNS / QQ 长连接）；`ctl.sh` 新增 `sbedit/sb-edit` 暂存二进制自动归位热替换，彻底规避运行态覆盖 `ETXTBSY` 文件忙报错。

- **模块化 UI 重构与按需分包（v1.7.1）**：顶栏新增 **`↶ / ↷` 撤销重做栈**（`Ctrl+Z / Ctrl+Y`）、**全局窗口拖拽文件直导遮罩**与未保存离开提醒；「分流 / 节点与订阅 / 特性」三页引入**二级胶囊筛选栏**告别长滚屏；主题化 `DialogProvider` 模态框全面替代原生 `confirm/prompt`（规避 Android WebView 静默拦截）；`React.lazy` 按需拆包并完善深浅双主题终端/Diff 对比度。

- **生态高阶算子与规则转换（v1.7.1）**：内置节点协议模板新建、智能加/去国旗 Emoji、一键剥离 `tls.ech`、正则批量重命名/剔除、链式代理 `detour` 批处理、节点反向导出标准分享链接 / Base64、SIP008 订阅解析、一键扫描自动生成国家分组；本地规则集直接支持粘贴转换 **Surge / Clash / QX `.list` / `payload:` / AdGuard `||domain^`** 经典规则，内置常用远程 `.srs` 规则集一键预设库、5 类场景分流矩阵全景表、总览拓扑流向图及顶栏中英双语切换。

- **订阅-策略组双向勾选挂载（v1.7.1）**：新增订阅支持「远程 Provider / 远程拉取直写官方内联 `outbounds` / 本地文件」三模式并自由多选目标策略组（未勾选的 `use_all_providers` 组自动拆分为显式 `providers` 排除新订阅）；存量订阅卡片与策略组卡片支持双向勾选/解绑。
- **全配置特性可视化编辑（v1.7.1）**：覆盖 `dns.servers` 增删改与 FakeIP v4/v6 网段、全局 `dns / route` 参数、`route.rule_set` 增删改、`inbounds` 全类型（`tun / ebpf / tproxy / redirect / mixed` 等）深层参数、`log / ntp / http_clients / experimental / services[api]` 面板密钥，以及**任意字段 JSONC 可视化树编辑器**（支持直接开关/新增任意冷门或新版本特性且保留注释）。

- **策略组类型无损互转 & 省流控制（v1.7.1）**：支持 `urltest`（自动测速）与 `selector`（手动选择）一键互转、地区组一键批量转手动省流、策略组重命名全局引用同步、安全删除自动清理父组引用，以及订阅 `health_check` 后台定时测速开关与本地代理回退拉取（Go / Node / KernelSU 三端对齐）。
- **DNS 规则编排、静态 Hosts 与跨层折返体检（v1.7.1）**：新增 `dns.rules` 可视化排序/增删与 `hosts` 静态域名映射管理；新增「国内 `cn` DNS 早于代理规则集引发跨国折返死锁」与末尾死规则一键诊断修复；数组上下移动与删除完整保留元素自身行尾 `//` 注释。
- **带行号源码编辑器（v1.7.1）**：支持同步滚动行号栏、关键词搜索跳转、指定行号定位、`Tab / Shift+Tab` 缩进及语法错误点击直达，优化手机竖屏自适应顶栏，所有落盘自动剥离 BOM 并统一为纯 UNIX LF。

- **无损 JSONC 编辑 + 多配置文件切换**：基于 `jsonc-parser` AST 局部补丁，完整保留中文 `//` 注释与原缩进；顶栏支持直接切换工作目录下多个配置文件（如 `config.json`、`config.json23`、`configs/*.json`）或另存新配置。
- **全格式一键导入 & 浏览器直解 `box.zip`（v1.7.1）**：支持直接导入原生 `sing-box` JSONC、**Clash / Mihomo `.yaml`**、**Xray `.json`**、Base64 订阅、多行分享链接，或整包导入手机 **`box.zip`**（纯前端零依赖解包主配置、`source/*.json` 规则集/订阅快照与虚拟 `box4` 体检上下文）。
- **官方内联节点（`outbounds`）+ `providers` 双流派通吃（v1.7.1）**：既支持 `reF1nd / xireiki` 的 `providers` / `outbound_providers` 订阅管理，也支持官方原版 `outbounds` 内联代理节点可视化搜索、参数编辑（Reality / uTLS / Hysteria2 端口跳跃与混淆 / AnyTLS / WireGuard）及引用自动清理。
- **14 项深度体检与一键无损修复（v1.7.1）**：自动识别并一键修复 FakeIP 路由顺序抢跑、广告规则置后失效、国内 `cn` 走 `doh.pub` 429 限流、全局测速组漏配官网/流量提示节点 `exclude`、免密 API 全网卡暴露、1.11–1.14 废弃字段迁移，以及 **`ebpf-in` 与 `box.tproxy` (`PROXY_MODE=0`) 双重劫持冲突**。
- **Android `box4` (`tproxy.conf`) 底层模式面板（v1.7.1）**：可视化切换 `PROXY_MODE`（`0/1` TPROXY、`2` REDIRECT、`3` Core 核心接管——切 `3` 前自动执行 `box.tproxy stop` 清空残余 iptables 链）、`PROXY_IPV6`、`BLOCK_QUIC` 与分应用代理黑白名单。
- **本地规则集无损热生效（v1/v2/v3）**：可视化编辑 `domain_suffix / domain / domain_keyword / domain_regex / ip_cidr / port / package_name / process_name`，自动按维度分离规则项避免误触发 `AND` 组合，无损保留复合逻辑规则；支持一键批量切换远程规则集镜像与 `http_client` / `download_detour` 下载通道。
- **全栈 DNS & 路由模拟器**：支持 TCP/UDP 协议栈、IPv4/IPv6 CIDR、端口与 Android 应用包名完整分流轨迹推演。
- **真内核预检 + 生死隔离救网**：保存前自动执行 `sing-box check` 并备份至 `.editor-backups/`；内置 **「紧急恢复网络」** 一键撤回透明代理 / Windows NRPT 恢复直连。

---

## 下载与使用（Releases）

| 发行包 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v1.7.4.zip` | **Android Root（box4 / KernelSU / Magisk / APatch）** | **推荐**：单文件 Go 二进制（免刷模块、免重启），含 `ctl.sh` 与 `install.sh` 一键安装并配置开机自启 |
| `sing-box-edit-windows-amd64-v1.7.4.exe` | **Windows 桌面端（64 位）** | **推荐**：单文件零依赖（无需 Node.js），双击无黑窗自动打开 `http://127.0.0.1:9099` |
| `sing-box-edit-ksu-v1.7.4.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | 纯静态 WebUI 模块，零后台进程 |
| `sing-box-edit-portable-v1.7.4.zip` | Linux / macOS / Node.js 桌面 | 便携版（需 Node.js 18+） |
| `sing-box-edit-web-static-v1.7.4.zip` | 任意浏览器 / 静态托管 | 纯离线静态页面，支持导入/转换各类配置与 `box.zip` |

### Android Root 免模块一键安装
1. 解压 `sb-edit-android-arm64-v1.7.4.zip` 到手机任意目录（如 `/sdcard/Download/sb-edit`）；
2. 在 Root 终端执行：
   ```sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ```
3. 手机浏览器直接打开 **`http://127.0.0.1:9099`**。

### Windows 桌面使用
- 将 `sing-box-edit-windows-amd64-v1.7.4.exe` 放进你的 `sing-box` 目录，双击即可无黑窗启动并打开 `http://127.0.0.1:9099`。

---

## 从源码构建与校验

```bash
npm install
npm run typecheck
go test -v ./cmd/sb-edit
npm run verify
npm run package
```
