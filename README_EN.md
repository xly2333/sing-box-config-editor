# sing-box Universal Lossless Config Editor (Windows + Android Root `box4` + Browser Offline)

**[中文](README.md) | [English](README_EN.md)**

A lossless JSONC configuration editor and multi-format converter built for **`sing-box 1.11 – 1.15` (official upstream & `reF1nd / xireiki` extended forks)**. Powered by a single-binary Go companion backend (**`sb-edit` on port `9099`**) and an offline-capable React WebUI, one codebase covers **Android Root module-free companion service**, **Windows zero-dependency desktop `.exe`**, **KernelSU WebUI module**, and **pure browser offline mode**.

## 3-Port Loopback Layout (Localhost-Only, Zero Auth Prompts)

- `http://127.0.0.1:9090` — Zashboard / Clash API
- `http://127.0.0.1:9999` — sing-box Native API Dashboard
- `http://127.0.0.1:9099` — **`sb-edit` Config Editor** (supports PWA "Add to Home Screen")

## What's new in v1.8.1

- **Faster instance checks.** The Windows launcher checks the adapter, backend, version and working directory before opening an existing editor. The identity probe skips core version checks and process scans.
- **Safer saves and workspace changes.** The editor and backend check the working directory and discard stale responses after a switch. A failed backup stops the write. Activating a profile requires a second confirmation if the core pre-check was skipped.
- **Lossless JSONC and consistent conversion.** Field edits and array moves preserve comments and indentation. Go, Node and TypeScript run against the same Clash, SS, Xray and SIP008 samples. A failed conversion leaves the previous subscription snapshot intact.
- **Readable controls and keyboard navigation.** Primary buttons, card text and code line numbers must meet the WCAG AA contrast threshold of 4.5:1 across four accents in both themes. The `/de-slop` rules allow one page-level primary action per screen and use Lucide icons. Keyboard focus stays inside open dialogs.
- **Automated tests.** Core and browser regression tests cover configuration edits, service control and workspace changes. Fault injection checks for low contrast, invalid performance samples, unexpected server identities and missing backups.

## Key features

- **Editing.** Switch between `config.json`, `config.json23` and `configs/*.json`, save a copy, undo and redo edits, and get a warning before discarding changes. Edit arbitrary JSONC fields in the tree or use search, line jumps, indentation and syntax error navigation in the source view. Writes use BOM-free UTF-8 and LF.
- **Import and export.** Drop in sing-box JSONC, Clash / Mihomo YAML, Xray JSON, subscriptions or share links. Open `box.zip` in the browser to inspect the configuration, rule sets and subscription snapshots. Create nodes from templates, rename in bulk, group by region, chain proxies and export share links.
- **Subscriptions and groups.** Manage upstream inline `outbounds` and fork-specific `providers` / `outbound_providers`. Fetch remote data or use local files, link subscriptions and groups from either side, switch between `urltest` and `selector`, and keep references in sync.
- **DNS and routing.** Order rules and manage Hosts, FakeIP, inbounds and remote rule sets. Convert Surge, Clash, QX and AdGuard rules, edit local rule sets while preserving compound conditions, and simulate DNS and routing decisions by domain, CIDR, protocol, port or Android package.
- **Diagnostics and recovery.** Check rule order, competing traffic interception, API exposure and deprecated fields. Run `sing-box check` when available, restore from `.editor-backups/` or roll back transparent proxy and Windows NRPT rules in an emergency.
- **Android box4.** Configure proxy mode, IPv6, QUIC and per-app lists in `tproxy.conf`. Switching to Core mode first clears transparent proxy chains. Configure eBPF bypass rules and stage upgrades with `ctl.sh`.

## Downloads & Quick Start (Releases)

| Artifact | Platform | Description |
| :--- | :--- | :--- |
| `sb-edit-android-arm64-v1.8.1.zip` | **Android Root (`box4` / KernelSU / Magisk / APatch)** | **Recommended**: Single Go binary (no module flash or reboot needed), includes `ctl.sh` & `install.sh` with boot autostart |
| `sing-box-edit-windows-amd64-v1.8.1.exe` | **Windows Desktop (x64)** | **Recommended**: Zero-dependency single `.exe` (no Node.js required), launches `http://127.0.0.1:9099` without a console window |
| `sing-box-edit-ksu-v1.8.1.zip` | Android KernelSU / APatch / Magisk (WebUI-X) | Pure static WebUI module, zero background daemon |
| `sing-box-edit-portable-v1.8.1.zip` | Linux / macOS / Node.js Desktop | Portable bundle (requires Node.js 18+) |
| `sing-box-edit-web-static-v1.8.1.zip` | Any Browser / Static Hosting | Pure offline static web app supporting multi-format & `box.zip` import |

Check the download against `SHA256SUMS.txt` from the same release.

### Android Root Module-Free Install
1. Extract `sb-edit-android-arm64-v1.8.1.zip` to a temporary folder (e.g., `/sdcard/Download/sb-edit`);
2. Run in a Root shell:
   ```sh
   su -c 'sh /sdcard/Download/sb-edit/install.sh'
   ```
3. Open **`http://127.0.0.1:9099`** in your mobile browser.

### Windows Desktop
- Place `sing-box-edit-windows-amd64-v1.8.1.exe` inside your `sing-box` directory and double-click to open `http://127.0.0.1:9099`.

---

## Build and verify from source

Use Node.js 24 (recommended), Go 1.23+, OpenSSL and Microsoft Edge. On Windows, install Git for Windows so the Go tests can find Git Bash automatically. Use `npm.cmd` in PowerShell if needed.

On a fresh checkout, run `npm run build` before `go test`. The Go service embeds the frontend from `dist/`. Browser checks also require a current Go binary.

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

For a release, run `npm run package` after type checking. It includes both `npm run build` and `npm run build:go` and writes five artifacts and their checksum list to `dist-release/`. Run the tests in the order shown above.
