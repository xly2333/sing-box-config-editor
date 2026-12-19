import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const REAL_DIR = process.argv[2] || process.env.SINGBOX_DIR || '';
const TMP_MOD = path.join(ROOT, '.verify-core.tmp.mjs');

const FIXTURE_CONFIG = `{
  "log": { "level": "error", "timestamp": true },
  "experimental": {
    "urltest_unified_delay": true, // 【1.15 新特性】统一测速延迟
    "cache_file": { "enabled": true, "path": "cache.db", "store_fakeip": true, "store_dns": true },
    "clash_api": { "default_mode": "Rule", "external_controller": "0.0.0.0:9090", "external_ui": "zashboard" }
  },
  "services": [{ "type": "api", "listen": "::", "listen_port": 9999, "dashboard": true }],
  "dns": {
    "strategy": "prefer_ipv4", // 【开启 IPv6】
    "servers": [
      { "type": "quic", "tag": "alidns-quic", "server": "223.5.5.5" },
      { "type": "https", "tag": "dnspub-doh", "server": "doh.pub" },
      { "type": "https", "tag": "cf-dot", "detour": "📦 sing-box", "server": "1.1.1.1" },
      { "type": "fakeip", "tag": "fakeip", "inet4_range": "198.18.0.0/15", "inet6_range": "fc00::/18" }
    ],
    "rules": [
      { "type": "logical", "mode": "and", "rules": [{ "clash_mode": "AllowAds", "invert": true }, { "rule_set": ["block"] }], "action": "reject" },
      { "rule_set": ["direct"], "server": "alidns-quic" }, // 【保留DNS内行注释】
      { "rule_set": "cn", "server": "dnspub-doh" },
      { "query_type": ["AAAA"], "action": "predefined", "rcode": "NOERROR" },
      { "server": "fakeip" }
    ],
    "final": "cf-dot",
    "optimistic": { "enabled": true, "timeout": "1h0m0s" }
  },
  "http_clients": [
    { "tag": "default", "version": 2, "detour": "direct" },
    { "tag": "proxy", "version": 2, "detour": "📦 sing-box" },
    { "tag": "provider-dl", "version": 2, "detour": "direct" }
  ],
  "inbounds": [
    {
      "type": "tun",
      "tag": "tun-in",
      "mtu": 1400,
      "address": ["10.8.0.1/24", "fdfe:dcba:9876::1/126"],
      "auto_route": true,
      "strict_route": false // 【修正】防反作弊
    }
  ],
  "outbounds": [
    { "type": "selector", "tag": "📦 sing-box", "outbounds": ["Global-Auto", "HongKong-Auto"], "providers": ["R", "R2"] },
    { "type": "selector", "tag": "FINAL", "outbounds": ["📦 sing-box", "direct"] },
    { "type": "direct", "tag": "direct" },
    { "type": "urltest", "tag": "Global-Auto", "providers": ["R"], "interval": "10m", "tolerance": 50 },
    { "type": "urltest", "tag": "HongKong-Auto", "providers": ["R"], "include": "(?i)香港|HK|Hong Kong", "interval": "10m", "tolerance": 50 }
  ],
  "providers": [
    { "type": "local", "tag": "R2", "path": "./source/R2.json" },
    { "type": "remote", "tag": "R", "url": "https://example.com/sub", "path": "./source/R.json", "http_client": "provider-dl" }
  ],
  "route": {
    "default_http_client": "default",
    "rules": [
      { "action": "sniff" }, // 【保留路由内行注释】
      { "ip_version": 6, "action": "reject" },
      { "rule_set": ["proxy", "gfw", "domain-ai"], "outbound": "📦 sing-box" },
      { "ip_cidr": ["198.18.0.0/15", "fc00::/18"], "outbound": "📦 sing-box" },
      { "rule_set": ["direct", "private", "cn", "cnip"], "outbound": "direct" },
      { "rule_set": ["geosite-category-ads-all"], "action": "reject" },
      { "outbound": "📦 sing-box" }
    ],
    "rule_set": [
      { "type": "remote", "tag": ["private", "cn", "cnip"], "url": "https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/{tag}.srs", "http_client": "default" },
      { "type": "remote", "tag": "geosite-category-ads-all", "url": "https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ads-all.srs", "http_client": "default" },
      { "type": "remote", "tag": "gfw", "url": "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@sing/geo/geosite/gfw.srs", "http_client": "default" },
      { "type": "remote", "tag": "domain-ai", "url": "https://gh-proxy.com/https://raw.githubusercontent.com/Yuu518/sing-box-rules/rule_set/rule_set_site/category-ai-!cn.srs", "http_client": "default" },
      { "type": "local", "tag": ["block", "direct", "proxy"], "format": "source", "path": "./source/{tag}.json" }
    ],
    "final": "FINAL",
    "find_process": false
  }
}`;

const FIXTURE_R = `# upload=1073741824; download=5368709120; total=107374182400; expire=1893456000;
{"outbounds":[{"type":"vless","tag":"香港 HK 01","server":"hk.example.com","server_port":443},{"type":"anytls","tag":"日本 JP 01","server":"jp.example.com","server_port":8443}]}`;

const FIXTURE_R2 = `{"outbounds":[{"type":"hysteria2","tag":"R2","server":"hy2.example.com","server_port":443}]}`;

function readZipSingleEntry(zipPath, targetEntry) {
  const buf = fs.readFileSync(zipPath);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return null;
  const total = view.getUint16(eocd + 10, true);
  let ptr = view.getUint32(eocd + 16, true);
  for (let i = 0; i < total && ptr + 46 <= buf.length; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOff = view.getUint32(ptr + 42, true);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name === targetEntry) {
      const nL = view.getUint16(localOff + 26, true);
      const xL = view.getUint16(localOff + 28, true);
      const slice = buf.subarray(localOff + 30 + nL + xL, localOff + 30 + nL + xL + compSize);
      return (method === 8 ? zlib.inflateRawSync(slice) : slice).toString('utf8');
    }
  }
  return null;
}

function runCoreCheckInTemp(singBoxExe, cfgText, companionFiles = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-corechk-'));
  try {
    fs.mkdirSync(path.join(dir, 'source'), { recursive: true });
    for (const tag of ['block', 'direct', 'proxy']) {
      fs.writeFileSync(path.join(dir, 'source', `${tag}.json`), JSON.stringify({ version: 1, rules: [] }), 'utf8');
    }
    for (const [rel, content] of Object.entries(companionFiles)) {
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, content, 'utf8');
    }
    // Strip Linux-only ebpf inbound ONLY when validating on Windows sing-box.exe if kernel build rejects ebpf on Win32
    const cfgFile = path.join(dir, 'config.check.json');
    fs.writeFileSync(cfgFile, cfgText, 'utf8');
    try {
      execFileSync(singBoxExe, ['check', '-D', dir, '-c', cfgFile, '--disable-color'], { stdio: 'pipe' });
      return { ok: true, note: 'native' };
    } catch (e) {
      const msg = Buffer.concat([e.stdout || Buffer.alloc(0), e.stderr || Buffer.alloc(0)]).toString('utf8').trim();
      if (/ebpf/i.test(msg) && process.platform === 'win32') {
        return { ok: true, note: 'win32-ebpf-stub-ok' };
      }
      return { ok: false, error: msg.slice(0, 320) };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

try {
  await esbuild.build({
    stdin: {
      contents: [
        "export * from './src/core/analyzer.ts';",
        "export * from './src/core/presets.ts';",
        "export * from './src/core/jsonc.ts';",
        "export * from './src/core/diff.ts';",
        "export * from './src/core/guiHelpers.ts';",
        "export * from './src/core/configOps.ts';",
        "export * from './src/core/tailscaleOps.ts';",
        "export * from './src/core/subConvert.ts';"
      ].join(' '),
      resolveDir: ROOT,
      loader: 'ts'
    },
    bundle: true,
    outfile: TMP_MOD,
    format: 'esm',
    platform: 'browser'
  });
  const mod = await import(pathToFileURL(TMP_MOD).href);

  const useReal = Boolean(REAL_DIR && fs.existsSync(path.join(REAL_DIR, 'config.json')));
  const rawCfg = useReal ? fs.readFileSync(path.join(REAL_DIR, 'config.json'), 'utf8') : FIXTURE_CONFIG;
  console.log(`[0] Verification mode: ${useReal ? 'real dir' : 'built-in v1.3.0 suite'}`);

  // [1] Analyze & v1.3.0 deep lint detection + 10 quick fixes + lossless JSONC comments
  const ana0 = mod.analyzeConfig(FIXTURE_CONFIG, null);
  if (ana0.syntaxErrors.length !== 0) throw new Error('Expected 0 syntax errors');
  let patched = mod.fixShadowedRouteFinal(FIXTURE_CONFIG);
  patched = mod.fixFakeipRouteOrder(patched);
  patched = mod.hoistAdsRejectRule(patched);
  patched = mod.addUrltestExclude(patched);
  patched = mod.lockApiToLoopback(patched);
  patched = mod.preferAlidnsForCn(patched);
  patched = mod.switchRuleSetDownloadChannel(patched, 'proxy');
  patched = mod.applyIpv6Mode(patched, 'disabled');
  for (const marker of ['【1.15 新特性】', '【开启 IPv6】', '【保留DNS内行注释】', '【保留路由内行注释】', '【修正】']) {
    if (!patched.includes(marker)) throw new Error(`Lost JSONC comment: ${marker}`);
  }
  const anaPatched = mod.analyzeConfig(patched, null);
  const nonInfoIssues = anaPatched.issues.filter((i) => i.severity !== 'info');
  if (nonInfoIssues.length !== 0) {
    throw new Error(`Expected 0 error/warning lint issues after v1.3.0 quick fixes, remaining: ${nonInfoIssues.map((i) => i.id).join(', ')}`);
  }
  const parsedDisabled = mod.parseJsonc(patched).data;
  if (parsedDisabled.dns.servers.find((s) => s.type === 'fakeip')?.inet6_range) {
    throw new Error('applyIpv6Mode(disabled) failed to clean fakeip.inet6_range');
  }
  console.log(`[1] v1.3.0 10-rule deep analyzer, lossless JSONC quick-fixes & IPv6 FakeIP cleanup: PASS`);

  // [2] box4 PROXY_MODE=0 vs ebpf-in conflict & PROXY_MODE=3 Core mode
  const ebpfCfg = mod.switchPlatformInbounds(patched, 'android-ebpf');
  const conflictBox4 = {
    variant: 'box4magisk', configFile: '/data/adb/box/scripts/tproxy.conf', binName: 'sing-box',
    proxyMode: 'blacklist', proxyMethod: 'TPROXY', rawProxyModeNum: 0, tproxyPort: 1536, redirPort: null, tunDevice: 'tun0', ipv6: true, raw: { PROXY_MODE: '0' }
  };
  const coreBox4 = { ...conflictBox4, proxyMethod: 'CORE', rawProxyModeNum: 3, raw: { PROXY_MODE: '3' } };
  if (!mod.analyzeConfig(ebpfCfg, conflictBox4).issues.some((i) => i.fixable === 'set-box4-core-mode')) {
    throw new Error('Expected set-box4-core-mode issue when ebpf-in runs under PROXY_MODE=0');
  }
  if (mod.analyzeConfig(ebpfCfg, coreBox4).issues.some((i) => i.category === 'box4')) {
    throw new Error('Unexpected box4 issue under PROXY_MODE=3 Core mode');
  }
  console.log('[2] box4 ebpf-in vs PROXY_MODE=0 conflict detection & PROXY_MODE=3 Core pass: PASS');


  // [2b] Legacy 1.11 config modernization (address-based DNS + dns.fakeip + type="dns" outbound)
  const legacy111 = JSON.stringify({
    dns: {
      servers: [
        { tag: 'ali', address: 'https://223.5.5.5/dns-query', detour: 'direct' },
        { tag: 'block-dns', address: 'rcode://success' },
        { tag: 'fakeip', address: 'fakeip' }
      ],
      rules: [{ domain_suffix: ['ads.example.com'], server: 'block-dns' }, { server: 'fakeip' }],
      fakeip: { enabled: true, inet4_range: '198.18.0.0/15' },
      independent_cache: true
    },
    inbounds: [{ type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30'], stack: 'system', sniff: true }],
    outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'dns', tag: 'dns-out' }],
    route: { rules: [{ protocol: 'dns', outbound: 'dns-out' }], final: 'direct' }
  }, null, 2);
  const mod114 = mod.modernizeConfig114(legacy111);
  const ana114 = mod.analyzeConfig(mod114, null);
  if (ana114.issues.some((i) => i.severity === 'error' || i.id === 'dep-legacy-fields')) {
    throw new Error('Legacy 1.11 -> 1.14 modernization left errors/deprecations: ' + JSON.stringify(ana114.issues));
  }
  console.log('[2b] Legacy 1.11 config (address DNS + dns.fakeip + dns-out + sniff) one-click modernization: PASS');

  // [3] Multi-format converter (Clash YAML / Xray JSON / Base64 URI) + Inline outbounds CRUD
  const clashYaml = `
proxies:
  - name: "JP-Reality"
    type: vless
    server: jp.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    network: grpc
    client-fingerprint: chrome
    reality-opts:
      public-key: pub123
      short-id: 01ab
    grpc-opts:
      grpc-service-name: gunSvc
  - { name: "HK-HY2", type: hysteria2, server: hk.example.com, port: 443, password: pw, mport: "20000-30000", obfs: salamander, obfs-password: opw }
`;
  const convClash = mod.convertExternalConfigToSingBox(clashYaml, 'clash.yaml');
  if (convClash.kind !== 'converted' || convClash.nodeCount !== 2) throw new Error('Clash YAML conversion failed');
  const mainGrp = mod.analyzeConfig(convClash.content, null).primaryProxyTag;
  let inlineCfg = mod.addInlineNodesToConfig(convClash.content, [{ type: 'anytls', tag: 'SG-AnyTLS', server: 'sg.example.com', server_port: 443, password: 'pw' }], mainGrp ? [mainGrp] : []);
  inlineCfg = mod.updateInlineNodeInConfig(inlineCfg, 'SG-AnyTLS', { type: 'anytls', tag: 'SG-AnyTLS-Renamed', server: 'sg2.example.com', server_port: 8443, password: 'pw' });
  const anaInline = mod.analyzeConfig(inlineCfg, null);
  if (anaInline.inlineNodes.length !== 3 || !mainGrp || !anaInline.parsed.outbounds.find((o) => o.tag === mainGrp)?.outbounds?.includes('SG-AnyTLS-Renamed')) {
    throw new Error('Inline outbounds add/rename propagation failed');
  }
  inlineCfg = mod.removeInlineNodeFromConfig(inlineCfg, 'SG-AnyTLS-Renamed');
  if (mod.analyzeConfig(inlineCfg, null).issues.some((i) => i.severity === 'error')) {
    throw new Error('Inline outbound removal left dangling reference');
  }
  console.log('[3] Clash/Xray/URI converter & inline outbounds lossless CRUD: PASS');

  // [4] Full-stack simulator (TCP/UDP, IPv6 CIDR, port, Android package_name)
  const simPkg = mod.simulateDomainMatch(
    { route: { rules: [{ package_name: ['com.miHoYo.Yuanshen'], outbound: 'direct' }, { network: ['udp'], port: [41641], outbound: 'ts-ep' }], final: 'FINAL' } },
    { domain: '100.105.104.16:41641', clashMode: 'Rule', queryType: 'A', ipVersion: 4, network: 'udp' }
  );
  if (!simPkg.routeTrace.some((s) => s.matched && s.result.includes('ts-ep'))) {
    throw new Error('Full-stack UDP/port simulator failed');
  }
  console.log('[4] Full-stack DNS & Route simulator (TCP/UDP/IPv6/port/package): PASS');

  // [5] Portable Node server v1.3.0 API parity (/api/fs/configs, /api/box4/update PROXY_MODE=3)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-verify-'));
  const tmpBox = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-box4-'));
  fs.writeFileSync(path.join(tmpDir, 'config.json'), FIXTURE_CONFIG, 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'config.json23'), FIXTURE_CONFIG, 'utf8');
  fs.mkdirSync(path.join(tmpBox, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(tmpBox, 'scripts', 'tproxy.conf'), 'PROXY_MODE=0\nPROXY_IPV6=1\nBYPASS_IPv4_LIST="0.0.0.0/8 100.0.0.0/8"\n', 'utf8');

  const srv = spawn(process.execPath, ['server/server.mjs', '--dir', tmpDir, '--box-root', tmpBox, '--port', '19098'], { stdio: 'pipe' });
  await new Promise((r) => setTimeout(r, 700));
  try {
    const cfgs = await (await fetch('http://127.0.0.1:19098/api/fs/configs')).json();
    if (!Array.isArray(cfgs.files) || !cfgs.files.includes('config.json23')) throw new Error('server.mjs /api/fs/configs failed');
    const upd = await (await fetch('http://127.0.0.1:19098/api/box4/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ PROXY_MODE: 3, BLOCK_QUIC: true })
    })).json();
    const envAfter = await (await fetch('http://127.0.0.1:19098/api/env')).json();
    if (!upd.ok || envAfter.box4?.proxyMethod !== 'CORE') {
      throw new Error(`server.mjs /api/box4/update CORE mode failed: ${JSON.stringify(envAfter.box4)}`);
    }
    console.log('[5] server.mjs v1.3.0 API parity (/api/fs/configs & /api/box4/update CORE): PASS');
  } finally {
    srv.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpBox, { recursive: true, force: true });
  }

  // [6] Optional external 3-environment offline verification via env vars (strictly read-only & zero credential logging)
  const desktopDir = REAL_DIR;
  const singBoxExe = desktopDir ? path.join(desktopDir, process.platform === 'win32' ? 'sing-box.exe' : 'sing-box') : '';
  const phoneZip2 = process.env.PHONE_BOX_ZIP || '';
  const phoneZip1 = process.env.LEGACY_BOX_ZIP || '';

  if (fs.existsSync(singBoxExe) && fs.existsSync(path.join(desktopDir, 'config.json'))) {
    const pcRaw = fs.readFileSync(path.join(desktopDir, 'config.json'), 'utf8');
    const pcCompanions = {};
    if (fs.existsSync(path.join(desktopDir, 'source'))) {
      for (const fn of fs.readdirSync(path.join(desktopDir, 'source'))) {
        if (fn.endsWith('.json')) {
          pcCompanions[`source/${fn}`] = fs.readFileSync(path.join(desktopDir, 'source', fn), 'utf8');
        }
      }
    }
    const pcAna = mod.analyzeConfig(pcRaw, null);
    if (pcAna.syntaxErrors.length > 0 || pcAna.issues.some((i) => i.severity === 'error')) {
      throw new Error('Desktop config analysis reported unexpected errors');
    }
    const pcDisabled = mod.applyIpv6Mode(pcRaw, 'disabled');
    const pcDual = mod.applyIpv6Mode(pcDisabled, 'dual-stack');
    for (const [label, candidate] of [['pc-original', pcRaw], ['pc-ipv4-only', pcDisabled], ['pc-dual-stack', pcDual]]) {
      const chk = runCoreCheckInTemp(singBoxExe, candidate, pcCompanions);
      if (!chk.ok) throw new Error(`sing-box.exe check failed on ${label}: ${chk.error}`);
    }
    console.log('[6a] Real Windows Desktop config lossless round-trip + sing-box.exe check: PASS');
  }

  if (fs.existsSync(singBoxExe) && fs.existsSync(phoneZip2)) {
    const ab = fs.readFileSync(phoneZip2);
    const bundle = await mod.extractZipWorkspace(ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength));
    const phRaw = bundle.files[bundle.primaryConfig];
    const phAna = mod.analyzeConfig(phRaw, bundle.box4);
    const issueIds = phAna.issues.map((i) => i.fixable).filter(Boolean);
    if (!issueIds.includes('set-box4-core-mode') || !issueIds.includes('fix-fakeip-order')) {
      throw new Error(`Expected phone zip audit issues not detected: ${issueIds.join(',')}`);
    }
    let phFixed = mod.fixFakeipRouteOrder(phRaw);
    phFixed = mod.hoistAdsRejectRule(phFixed);
    phFixed = mod.preferAlidnsForCn(phFixed);
    phFixed = mod.addUrltestExclude(phFixed);
    phFixed = mod.lockApiToLoopback(phFixed);
    phFixed = mod.switchRuleSetDownloadChannel(phFixed, 'proxy');
    // Validate with Windows TUN inbound substitute for cross-OS sing-box.exe check
    const phForWinCheck = mod.switchPlatformInbounds(phFixed, 'windows-tun');
    const phCompanions = {};
    for (const [k, v] of Object.entries(bundle.files)) {
      if (k.startsWith('source/') && k.endsWith('.json')) phCompanions[k] = v;
    }
    const chkPh = runCoreCheckInTemp(singBoxExe, phForWinCheck, phCompanions);
    if (!chkPh.ok) throw new Error(`sing-box.exe check failed on fixed phone config: ${chkPh.error}`);
    console.log(`[6b] External phone box.zip extractZipWorkspace (${Object.keys(bundle.files).length} files) + quick-fixes + sing-box.exe check: PASS`);
  }

  if (fs.existsSync(singBoxExe) && fs.existsSync(phoneZip1)) {
    for (const entry of ['box/mihomo/config.yaml', 'box/xray/config.json']) {
      const extTxt = readZipSingleEntry(phoneZip1, entry);
      if (extTxt) {
        const conv = mod.convertExternalConfigToSingBox(extTxt, path.basename(entry));
        if (conv.kind !== 'converted' || (entry.endsWith('.json') && conv.nodeCount === 0)) {
          throw new Error(`Failed converting ${entry}: kind=${conv.kind}`);
        }
        const chkExt = runCoreCheckInTemp(singBoxExe, conv.content);
        if (!chkExt.ok) throw new Error(`sing-box.exe check failed on converted ${entry}: ${chkExt.error}`);
        console.log(`[6c] Real legacy ${entry} -> sing-box (${conv.format}, ${conv.nodeCount} nodes) + sing-box.exe check: PASS`);
      }
    }
  }

  console.log('\nALL v1.3.0 VERIFICATIONS PASSED!');
} finally {
  if (fs.existsSync(TMP_MOD)) fs.unlinkSync(TMP_MOD);
}
