# sing-box Universal Lossless Config Editor (Windows + Android Root `box4` + Browser Offline)

**[中文](README.md) | [English](README_EN.md)**

A lossless JSONC configuration editor and multi-format converter built for **`sing-box 1.11 – 1.15` (official upstream & `reF1nd / xireiki` extended forks)**. Powered by a single-binary Go companion backend (**`sb-edit` on port `9099`**) and an offline-capable React WebUI, one codebase covers **Android Root module-free companion service**, **Windows zero-dependency desktop `.exe`**, **KernelSU WebUI module**, and **pure browser offline mode**.

## 3-Port Loopback Layout (Localhost-Only, Zero Auth Prompts)

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box Native API Dashboard
- `http://127.0.0.1:9099` — **`sb-edit` Config Editor** (supports PWA "Add to Home Screen")

## Key Features (`v1.3.0`)

- **Lossless JSONC Editing & Multi-Config Switcher**: AST-level partial patching via `jsonc-parser` preserves inline `//` comments and formatting; switch across multiple workspace config files (`config.json`, `config.json23`, `configs/*.json`) or save-as from the top bar.
- **Universal Multi-Format Import & Browser `box.zip` Extractor**: Directly load or convert native `sing-box` JSONC, **Clash / Mihomo `.yaml`** (inline `proxies` & `proxy-providers`), **Xray `.json`**, Base64 subscriptions, bulk share URIs, or full Android **`box.zip`** archives (zero-dependency browser extraction of configs, `source/*.json` rule-sets, and virtual `box4` diagnostics).
- **Official Inline `outbounds` + `providers` Dual-Paradigm Support**: Manage official inline proxy `outbounds` (search, add/edit/delete with automatic group reference cleanup; supports Reality, uTLS, Hysteria2 port-hopping & Salamander obfs, AnyTLS, WireGuard) alongside `reF1nd / xireiki` `providers` / `outbound_providers`.
- **10 Deep Lint Checks & 1-Click Lossless Fixes**: Detect and fix FakeIP vs. domestic CN route ordering, recursive logical ad-block hoisting, `doh.pub` HTTP 429 rate-limit mitigation (`cn` -> `alidns-quic`), `urltest` promo/quota node `exclude` filters, unauthenticated public API exposure (`127.0.0.1` binding), `1.11 -> 1.15` deprecated field migration (`address` DNS, `dns.fakeip`, `dns-out`, inbound `sniff`), and **`ebpf-in` vs. `box4` `PROXY_MODE=0` dual-hijack conflicts**.
- **Android `box4` (`tproxy.conf`) Control Panel**: Unified `/api/fs/configs` and `/api/box4/update` across Go, Node, and KernelSU bridges; switch `PROXY_MODE` (`0/1` TPROXY, `2` REDIRECT, `3` Core mode for `ebpf-in`/`tun-in` with automatic `box.tproxy stop` cleanup) and per-app blacklists/whitelists.
- **Lossless Local Rule-Set Editor (v1–v3) & Full-Stack Simulator**: Edit `domain_suffix`, `domain`, `domain_keyword`, `domain_regex`, `ip_cidr`, `port`, `package_name`, and `process_name` as orthogonal rule objects without clobbering composite logical rules; batch-switch remote rule-set mirrors and `http_client` / `download_detour`; simulate DNS & Route traces across TCP/UDP, IPv4/IPv6 CIDR, ports, and Android package names.
- **Real Core Pre-Check & Emergency Network Recovery**: Validates edits with `sing-box check` before saving (preserving file ownership/permissions and rotating `.editor-backups/`); includes a 1-click **Emergency Network Recovery** button to roll back transparent proxy / Windows NRPT rules.

---

## Downloads & Quick Start (Releases)

| Artifact | Platform | Description |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v1.3.0.zip` | **Android Root (`box4` / KernelSU / Magisk / APatch)** | **Recommended**: Single Go binary (no module flash or reboot needed), includes `ctl.sh` & `install.sh` with boot autostart |
| `sing-box-edit-windows-amd64-v1.3.0.exe` | **Windows Desktop (x64)** | **Recommended**: Zero-dependency single `.exe` (no Node.js required), launches `http://127.0.0.1:9099` without a console window |
| `sing-box-edit-ksu-v1.3.0.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | Pure static WebUI module, zero background daemon |
| `sing-box-edit-portable-v1.3.0.zip` | Linux / macOS / Node.js Desktop | Portable bundle (requires Node.js 18+) |
| `sing-box-edit-web-static-v1.3.0.zip` | Any Browser / Static Hosting | Pure offline static web app supporting multi-format & `box.zip` import |

### Android Root Module-Free Install
1. Extract `sb-edit-android-arm64-v1.3.0.zip` to a temporary folder (e.g., `/sdcard/Download/sb-edit`);
2. Run in a Root shell:
   ```sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ```
3. Open **`http://127.0.0.1:9099`** in your mobile browser.

### Windows Desktop
- Place `sing-box-edit-windows-amd64-v1.3.0.exe` inside your `sing-box` directory and double-click to open `http://127.0.0.1:9099`.

---

## Build & Verify from Source

```bash
npm install
npm run typecheck
go test -v ./cmd/sb-edit
npm run verify
npm run package
```
