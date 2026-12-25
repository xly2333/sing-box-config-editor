# sing-box Universal Lossless Config Editor (Windows + Android Root `box4` + Browser Offline)

**[中文](README.md) | [English](README_EN.md)**

A lossless JSONC configuration editor and multi-format converter built for **`sing-box 1.11 – 1.15` (official upstream & `reF1nd / xireiki` extended forks)**. Powered by a single-binary Go companion backend (**`sb-edit` on port `9099`**) and an offline-capable React WebUI, one codebase covers **Android Root module-free companion service**, **Windows zero-dependency desktop `.exe`**, **KernelSU WebUI module**, and **pure browser offline mode**.

## 3-Port Loopback Layout (Localhost-Only, Zero Auth Prompts)

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box Native API Dashboard
- `http://127.0.0.1:9099` — **`sb-edit` Config Editor** (supports PWA "Add to Home Screen")

## Key Features (`v1.7.4`)

- **De-Slopped UI Refinement & First-Screen LCP Optimization (v1.7.4)**: Flattened inner card blocks to subtle background tints, neutralized routine action buttons (reserving color for primary/destructive/state cues), removed duplicate issue severity pills and unsaved badges while keeping full button labels readable across viewports; added early parallel `/api/env` + `config.json` prefetch in `index.html`, overview-first rendering, lazy converter/preset loading, static gzip compression in both Go and Node servers (cutting simulated 4×CPU Fast 3G mobile LCP from 7.65s to 2.27s), and `npm run verify:perf` plus layout anti-regression guards.

- **sing-box Native + Zashboard Hybrid Aesthetic & Lucide Icon Set (v1.7.3)**: Aligned with the native sing-box dashboard (`:9999`) warm-neutral palette (`#181818 / #1e1e1e / #292929` dark, `#f0f0f0 / #fafafa / #ffffff` light), desaturated Morandi semantics, soft radii, monochrome primary accent, and a 4-way top-bar Accent switcher (Mono / Blue / Sage / Amber); combined with Zashboard-grade density, elevated segmented sliders, mobile dock, and uniform `1.75px` `lucide-react` icons.

- **Full-Stack Audit Hardening, Modular Refactor & De-Slopped Utility UI (v1.7.2)**: Redesigned UI palette and hierarchy into a clean neutral graphite dark / crisp flat light workbench (documented in `DESIGN.md`); modularized Go, Node, and frontend core files under a 20 KB size guard with real-browser layout E2E verification; fixed inline-node batch rename group-reference propagation, CSV input trailing comma handling, Enter-key guard on destructive dialogs, dirty-draft preservation on refresh/box4 save, and single-line mobile bottom navigation.

- **eBPF Kernel-Level CNIP Bypass, Direct Whitelist Guard & `ETXTBSY`-Free Staged Upgrade (v1.7.1)**: Visual controls and 1-click lint fix for `ebpf-in` `local.bypass_rule_set: ["cnip"]`, `local.dns_mode`, and `local.ipv6` (preserving Linux kernel 0ms `ENETUNREACH` Happy Eyeballs IPv6->IPv4 fallback for WeChat on IPv4-only Wi-Fi); 1-click hoisting of local `direct` whitelist rules ahead of `geosite-category-ads-all` to prevent false-positive blocking of WeChat/QQ HTTPDNS; `ctl.sh` automatically consumes staged `sbedit/sb-edit` binaries on restart without `ETXTBSY` errors.

- **Modular UI Refactor & Code Splitting (v1.7.1)**: Top-bar **Undo / Redo stack** (`Ctrl+Z / Ctrl+Y`), **full-window drag-and-drop import overlay**, and unsaved-changes guard; secondary pill sub-navigation across Routing / Proxies / Features tabs; themed `DialogProvider` modals replacing all native browser `confirm/prompt` dialogs for Android WebView compatibility; `React.lazy` chunk splitting and refined light/dark terminal & diff contrast.

- **Node Batch Operators & Classical Rule Converter (v1.7.1)**: Create nodes from 10 protocol templates, batch add/strip country flag emojis, strip `tls.ech`, regex rename/filter, batch set chain-proxy `detour`, reverse-export nodes to share URIs / Base64, parse SIP008 JSON, and auto-generate regional groups; paste Surge / Clash / QX / AdGuard classical rules directly into local rule-sets, install curated remote `.srs` presets in 1 click, inspect the 5-scenario DNS/Route behavioral matrix & live topology pipeline, and switch topbar/nav UI between Chinese & English.

- **Bidirectional Subscription-Group Binding (v1.7.1)**: Add subscriptions in 3 modes (Remote Provider, Remote-to-Inline `outbounds` for official cores, or Local Provider) with multi-group selection and automatic `use_all_providers` splitting on unchecked groups; toggle bindings from either subscription cards or group cards.
- **Full-Config Visual Editing & Universal JSONC Feature Tree (v1.7.1)**: Visual CRUD and deep parameter controls for `dns.servers` & FakeIP v4/v6 ranges, `route.rule_set` & route globals, `inbounds` (`tun / ebpf / tproxy / redirect / mixed`), `log / ntp / http_clients / experimental / services[api]` secrets, plus a searchable **Universal JSONC Feature Tree Editor** to toggle or add arbitrary/experimental fields losslessly.

- **Lossless Group Type Conversion & Probe Traffic Control (v1.7.1)**: 1-click switch between `urltest` and manual `selector`, batch regional-to-manual conversion, global reference-propagating group rename & safe delete, provider `health_check` toggle, and automatic local-proxy fallback for subscription fetching across Go, Node, and KernelSU bridges.
- **Visual `dns.rules` & Static Hosts Editor + Cross-Layer Boomerang Lint (v1.7.1)**: Reorder/add/delete `dns.rules`, manage `hosts` static mappings, and auto-fix domestic `cn` DNS vs. proxy route boomerang deadlocks; AST raw-slice array move/delete preserves each item's own inline `//` comments.
- **Line-Numbered Code Editor & Mobile Portrait Topbar (v1.7.1)**: Synchronized line gutter, keyword search, jump-to-line, `Tab / Shift+Tab` indentation, 1-click syntax-error jump, zero-overflow mobile topbar, and automatic BOM-free UNIX LF normalization on all writes.

- **Lossless JSONC Editing & Multi-Config Switcher**: AST-level partial patching via `jsonc-parser` preserves inline `//` comments and formatting; switch across multiple workspace config files (`config.json`, `config.json23`, `configs/*.json`) or save-as from the top bar.
- **Universal Multi-Format Import & Browser `box.zip` Extractor**: Directly load or convert native `sing-box` JSONC, **Clash / Mihomo `.yaml`** (inline `proxies` & `proxy-providers`), **Xray `.json`**, Base64 subscriptions, bulk share URIs, or full Android **`box.zip`** archives (zero-dependency browser extraction of configs, `source/*.json` rule-sets, and virtual `box4` diagnostics).
- **Official Inline `outbounds` + `providers` Dual-Paradigm Support**: Manage official inline proxy `outbounds` (search, add/edit/delete with automatic group reference cleanup; supports Reality, uTLS, Hysteria2 port-hopping & Salamander obfs, AnyTLS, WireGuard) alongside `reF1nd / xireiki` `providers` / `outbound_providers`.
- **14 Deep Lint Checks & 1-Click Lossless Fixes**: Detect and fix FakeIP vs. domestic CN route ordering, recursive logical ad-block hoisting, `doh.pub` HTTP 429 rate-limit mitigation (`cn` -> `alidns-quic`), `urltest` promo/quota node `exclude` filters, unauthenticated public API exposure (`127.0.0.1` binding), `1.11 -> 1.15` deprecated field migration (`address` DNS, `dns.fakeip`, `dns-out`, inbound `sniff`), and **`ebpf-in` vs. `box4` `PROXY_MODE=0` dual-hijack conflicts**.
- **Android `box4` (`tproxy.conf`) Control Panel**: Unified `/api/fs/configs` and `/api/box4/update` across Go, Node, and KernelSU bridges; switch `PROXY_MODE` (`0/1` TPROXY, `2` REDIRECT, `3` Core mode for `ebpf-in`/`tun-in` with automatic `box.tproxy stop` cleanup) and per-app blacklists/whitelists.
- **Lossless Local Rule-Set Editor (v1–v3) & Full-Stack Simulator**: Edit `domain_suffix`, `domain`, `domain_keyword`, `domain_regex`, `ip_cidr`, `port`, `package_name`, and `process_name` as orthogonal rule objects without clobbering composite logical rules; batch-switch remote rule-set mirrors and `http_client` / `download_detour`; simulate DNS & Route traces across TCP/UDP, IPv4/IPv6 CIDR, ports, and Android package names.
- **Real Core Pre-Check & Emergency Network Recovery**: Validates edits with `sing-box check` before saving (preserving file ownership/permissions and rotating `.editor-backups/`); includes a 1-click **Emergency Network Recovery** button to roll back transparent proxy / Windows NRPT rules.

---

## Downloads & Quick Start (Releases)

| Artifact | Platform | Description |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v1.7.4.zip` | **Android Root (`box4` / KernelSU / Magisk / APatch)** | **Recommended**: Single Go binary (no module flash or reboot needed), includes `ctl.sh` & `install.sh` with boot autostart |
| `sing-box-edit-windows-amd64-v1.7.4.exe` | **Windows Desktop (x64)** | **Recommended**: Zero-dependency single `.exe` (no Node.js required), launches `http://127.0.0.1:9099` without a console window |
| `sing-box-edit-ksu-v1.7.4.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | Pure static WebUI module, zero background daemon |
| `sing-box-edit-portable-v1.7.4.zip` | Linux / macOS / Node.js Desktop | Portable bundle (requires Node.js 18+) |
| `sing-box-edit-web-static-v1.7.4.zip` | Any Browser / Static Hosting | Pure offline static web app supporting multi-format & `box.zip` import |

### Android Root Module-Free Install
1. Extract `sb-edit-android-arm64-v1.7.4.zip` to a temporary folder (e.g., `/sdcard/Download/sb-edit`);
2. Run in a Root shell:
   ```sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ```
3. Open **`http://127.0.0.1:9099`** in your mobile browser.

### Windows Desktop
- Place `sing-box-edit-windows-amd64-v1.7.4.exe` inside your `sing-box` directory and double-click to open `http://127.0.0.1:9099`.

---

## Build & Verify from Source

```bash
npm install
npm run typecheck
go test -v ./cmd/sb-edit
npm run verify
npm run package
```
