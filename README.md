# sing-box 配置修改器（Windows + KernelSU box4magisk 多端版）

专为 `sing-box 1.14 / 1.15-xireiki (reF1nd)` 打造的无损 JSONC 配置修改器。一套纯离线前端引擎，通过极薄环境适配层同时覆盖 **Windows / Linux 桌面端**、**Android KernelSU（box4magisk / Box for Root）WebUI** 以及 **纯浏览器离线模式**。

## 核心特性

- **无损 JSONC 编辑**：基于 `jsonc-parser` AST 局部补丁，修改任意配置均完整保留中文 `//` 注释与原格式。
- **真内核预检 + 原子备份回滚**：保存前自动执行 `sing-box check -D <workDir> -c <tmp>`，拦截语法/引用错误；落盘前自动备份到 `.editor-backups/`，支持 Diff 对比与一键回滚。
- **本地规则集热生效**：可视化维护 `source/{proxy,direct,block}.json`，利用 sing-box 1.10+ 本地规则集热加载特性，修改即生效、无需重启。
- **订阅与正则实时预览**：解析 `providers` 订阅源缓存文件首行 `# upload=...; download=...; total=...; expire=...;` 流量与到期头；支持 `hysteria2://` / `vless://` / `anytls://` / `trojan://` 分享链接一键导入本地节点；兼容 Go `(?i)` 正则实时预览地区组节点命中结果。
- **1.14 / 1.15-xireiki 深度体检与联动**：
  - 支持 1.14 批量 `rule_set` 数组 `tag` + `{tag}` 占位符展开与全链路引用校验；
  - 自动检测被遮蔽的 `route.final` / `dns.final`、1.14/1.15 弃用字段、自定义 `clash_mode`（如 `AllowAds`）；
  - 一键联动切换 IPv6 三态策略（纯 IPv4 / 仅直连双栈·代理禁 v6 / 全双栈）；
  - Windows 游戏反作弊护盾（`strict_route: false`、`find_process: false`）与游戏直连域名 DNS+Route 双处同步；
  - **Windows TUN ↔ Android box4magisk TPROXY** 入站一键转换。
- **KernelSU 零后台进程**：纯静态模块（约 **102 KB**），通过 `window.ksu.exec` 直接以 Root 权限读写 `/data/adb/box/sing-box/`，自动解析 `/data/adb/box/scripts/box.config`（兼容 `tproxy.conf` 与 `settings.ini`）校验透明代理端口并联动 `box.service` / `box.tproxy`。

---

## 下载与使用（Releases）

在右侧 **Releases** 下载对应平台的打包产物：

| 发行包 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| `sing-box-edit-ksu-v*.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | 刷入后在模块列表点击「打开 WebUI」，零后台进程，不覆盖 `box4magisk` |
| `sing-box-edit-portable-v*.zip` | Windows / Linux / macOS | 解压即用（需 Node.js 18+，无需 `node_modules`），内置 `start-windows.vbs` / `.bat` / `start-linux.sh` |
| `sing-box-edit-web-static-v*.zip` | 任意浏览器 / 静态托管 | 纯离线静态页面，支持导入/导出 `config.json` |

### Android KernelSU（box4magisk）安装
1. 下载 `sing-box-edit-ksu-v*.zip`；
2. 打开 **KernelSU 管理器 → 模块 → 从本地安装**，刷入后重启；
3. 在模块列表点击 **「sing-box 配置修改器 WebUI」→ 打开 WebUI**，默认自动连接 `/data/adb/box/sing-box/` 与 `/data/adb/box/scripts/box.config`。

### Windows / Linux 桌面使用
1. 解压 `sing-box-edit-portable-v*.zip` 到任意目录（或直接放到 `sing-box` 目录下）；
2. Windows 双击 `start-windows.vbs`（无黑窗）或运行：
   ```powershell
   node server/server.mjs --dir "C:\path\to\sing-box" --port 7523
   ```
3. Linux / macOS 运行：
   ```bash
   ./start-linux.sh /path/to/sing-box
   ```
4. 浏览器访问 `http://127.0.0.1:7523`。若工作目录存在 `sing-box.start.vbs` / `sing-box.stop.vbs`，界面启停将自动复用其 NRPT DNS 防泄漏逻辑。

---

## 从源码构建与打包

```bash
npm install
npm run typecheck   # TypeScript 严格检查
npm run package     # 一次性生成 dist/、KernelSU 模块包、桌面便携包、纯静态包及 SHA256SUMS.txt
npm run verify      # 运行核心引擎自检（可选传入真实 sing-box 目录路径）
```
