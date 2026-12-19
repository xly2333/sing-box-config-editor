# sing-box Universal Config Editor (v1.3.0)

Lossless JSONC config editor and multi-format converter for **sing-box 1.11–1.15** (official + `reF1nd / xireiki` extensions), with a dual-platform Go backend (`sb-edit` on `127.0.0.1:9099`), KernelSU WebUI module, and offline browser mode.

## Highlights (v1.3.0)
- **Universal Import & Browser ZIP Extraction**: Load or convert native `sing-box` JSONC, Clash/Mihomo YAML (`proxies` & `proxy-providers`), Xray JSON, Base64/URI subscriptions, legacy 1.11 configs, or `box.zip` archives.
- **Inline Outbounds + Providers**: Manage both official inline `outbounds` (Reality, uTLS, Hysteria2 port-hopping/obfs, AnyTLS, WireGuard) and `providers` / `outbound_providers`.
- **Multi-Config Switcher & Box4 `PROXY_MODE=3` Panel**: Switch/save-as across workspace configs and manage `tproxy.conf` (`PROXY_MODE` 0/1/2/3 Core with residual TPROXY cleanup) across Go, Node, and KSU bridges.
- **10 Deep Lint Checks & Lossless Fixes**: FakeIP vs CN ordering, recursive logical adblock hoisting, `doh.pub` 429 mitigation, `urltest` promo-node exclusion, loopback API locking, and 1.11 → 1.15 migration.
- **Lossless Rule-Set Editor & Full-Stack Simulator**: Preserves `port`, `domain_regex`, `package_name`, and `process_name` as orthogonal rules; simulates TCP/UDP, IPv4/IPv6 CIDR, ports, and package names.

See [中文说明](README.md) or [docs/RELEASE_v1.3.0_ZH_EN.md](docs/RELEASE_v1.3.0_ZH_EN.md) for full bilingual release notes.
