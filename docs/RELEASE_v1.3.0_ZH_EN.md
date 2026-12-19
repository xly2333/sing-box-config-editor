# sing-box 配置修改器 v1.3.0 中英双文说明 / Bilingual Release Notes

## 中文说明
- **双端通用与全格式适配**：同步支持 Windows 单文件桌面版、Android Root `sb-edit` 伴生服务、KernelSU WebUI 模块与纯浏览器离线模式；兼容 `reF1nd / xireiki`、`sing-box 1.12–1.15` 官方流派、旧版 `1.10–1.11` 一键升级，以及 Clash/Mihomo YAML、Xray JSON、Base64/URI 与 `box.zip`。
- **关键修复与体验保障**：修复 React 19 `Ctrl+S` Hook 条件嵌套崩溃；本地规则集编辑按维度拆分并无损保留 `port` / `domain_regex` / `package_name`；`box4` `PROXY_MODE=3` (Core/eBPF) 切换前自动清理残余 TPROXY 链。

## English Summary
- **Dual-Platform & Universal Compatibility**: Ships as a standalone Windows GUI binary, Android Root `sb-edit` service, KernelSU WebUI module, and offline web workspace; supports `reF1nd / xireiki`, official `1.12–1.15`, one-click `1.10–1.11` migration, Clash/Mihomo YAML, Xray JSON, Base64/URI, and `box.zip`.
- **Key Fixes & Safeguards**: Fixes the React 19 `Ctrl+S` conditional hook crash; preserves `port`, `domain_regex`, and `package_name` as orthogonal rules in local rule-sets; clears leftover TPROXY chains before switching `box4` to `PROXY_MODE=3` (Core/eBPF).
