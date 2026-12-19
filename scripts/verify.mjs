import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const REAL_DIR = process.argv[2] || process.env.SINGBOX_DIR || '';
const TMP_MOD = path.join(ROOT, '.verify-core.tmp.mjs');

const FIXTURE_CONFIG = `{
  "log": { "level": "error", "timestamp": true },
  "experimental": {
    "urltest_unified_delay": true, // 【1.15 新特性】统一测速延迟
    "cache_file": { "enabled": true, "path": "cache.db", "store_fakeip": true, "store_dns": true },
    "clash_api": { "default_mode": "Rule", "external_controller": "127.0.0.1:9090", "external_ui": "zashboard" }
  },
  "services": [{ "type": "api", "listen": "127.0.0.1", "listen_port": 9999, "dashboard": true }],
  "dns": {
    "strategy": "prefer_ipv4", // 【开启 IPv6】
    "servers": [
      { "type": "quic", "tag": "alidns-quic", "server": "223.5.5.5" },
      { "type": "https", "tag": "cf-dot", "detour": "📦 sing-box", "server": "1.1.1.1" },
      { "type": "fakeip", "tag": "fakeip", "inet4_range": "198.18.0.0/15" }
    ],
    "rules": [
      { "type": "logical", "mode": "and", "rules": [{ "clash_mode": "AllowAds", "invert": true }, { "rule_set": ["block"] }], "action": "reject" },
      { "rule_set": ["direct"], "server": "alidns-quic" }, // 【保留DNS内行注释】
      { "query_type": ["AAAA"], "action": "predefined", "rcode": "NOERROR" },
      { "server": "fakeip" }
    ],
    "final": "cf-dot",
    "optimistic": { "enabled": true, "timeout": "1h0m0s" }
  },
  "http_clients": [
    { "tag": "default", "version": 2, "detour": "direct" },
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
    { "type": "selector", "tag": "📦 sing-box", "outbounds": ["HongKong-Auto"], "providers": ["R", "R2"] },
    { "type": "selector", "tag": "FINAL", "outbounds": ["📦 sing-box", "direct"] },
    { "type": "direct", "tag": "direct" },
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
      { "rule_set": ["direct", "private", "cn", "cnip"], "outbound": "direct" },
      { "rule_set": ["geosite-category-ads-all", "block"], "action": "reject" },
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
        "export * from './src/core/tailscaleOps.ts';"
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
  const rawR = useReal && fs.existsSync(path.join(REAL_DIR, 'source', 'R.json'))
    ? fs.readFileSync(path.join(REAL_DIR, 'source', 'R.json'), 'utf8')
    : FIXTURE_R;
  const rawR2 = useReal && fs.existsSync(path.join(REAL_DIR, 'source', 'R2.json'))
    ? fs.readFileSync(path.join(REAL_DIR, 'source', 'R2.json'), 'utf8')
    : FIXTURE_R2;

  console.log(`[0] Verification mode: ${useReal ? `real dir (${REAL_DIR})` : 'built-in fixture'}`);

  const ana = mod.analyzeConfig(rawCfg, null);
  if (ana.syntaxErrors.length !== 0) throw new Error('Expected 0 syntax errors');
  if (ana.issues.some((i) => i.severity === 'error')) throw new Error('Unexpected lint errors');
  console.log(`[1] Analyze & 1.14 batch rule_set expansion (${ana.expandedRuleSets.length} rule_sets): PASS`);

  const fixed = mod.fixShadowedRouteFinal(FIXTURE_CONFIG);
  for (const marker of ['【1.15 新特性】', '【开启 IPv6】', '【修正】']) {
    if (!fixed.includes(marker)) throw new Error(`Lost JSONC comment: ${marker}`);
  }
  if (mod.analyzeConfig(fixed, null).issues.some((i) => i.id === 'shadow-route-final')) {
    throw new Error('shadow-route-final not fixed');
  }
  console.log('[2] Lossless JSONC comment preservation & diff:', mod.computeLineDiff(FIXTURE_CONFIG, fixed, 2).length, 'lines PASS');

  const fakeBox4 = {
    variant: 'box4magisk',
    configFile: '/data/adb/box/scripts/box.config',
    binName: 'sing-box',
    proxyMode: 'blacklist',
    proxyMethod: 'TPROXY',
    tproxyPort: 9898,
    redirPort: 9797,
    tunDevice: 'tun0',
    ipv6: true,
    raw: {}
  };
  if (!mod.analyzeConfig(FIXTURE_CONFIG, fakeBox4).issues.some((i) => i.id === 'box4-missing-tproxy')) {
    throw new Error('Expected box4-missing-tproxy');
  }
  const boxSynced = mod.syncBox4Inbound(rawCfg, fakeBox4);
  if (mod.analyzeConfig(boxSynced, fakeBox4).issues.some((i) => i.category === 'box4')) {
    throw new Error('Box4 sync failed');
  }
  console.log('[3] box4magisk TPROXY detection & sync: PASS');

  const pfR = mod.parseProviderFile(rawR);
  const pfR2 = mod.parseProviderFile(rawR2);
  const hkRes = mod.filterNodesByPattern(pfR.nodes, '(?i)香港|HK|Hong Kong|HongKong');
  if (pfR.nodes.length === 0 || hkRes.error || hkRes.matched.length === 0) throw new Error('Provider parse/regex failed');
  console.log(`[4] Provider parse & Go (?i) regex: R=${pfR.nodes.length} (HK=${hkRes.matched.length}), R2=${pfR2.nodes.length} PASS`);

  // v1.2.0: 7-protocol bulk & Base64 share-link parser
  const vmessJson = Buffer.from(JSON.stringify({ v: '2', ps: 'VMess-Node', add: 'vm.example.com', port: '443', id: '00000000-0000-0000-0000-000000000001', aid: '0', net: 'ws', path: '/ws', tls: 'tls' })).toString('base64');
  const ssAuth = Buffer.from('2022-blake3-aes-128-gcm:sspass').toString('base64');
  const multiLinks = [
    'hysteria2://pass123@example.com:443/?sni=example.com&obfs=salamander&obfs-password=obfspw#TestHY2',
    'vless://00000000-0000-0000-0000-000000000002@vl.example.com:443?security=reality&pbk=pubkey&sid=01&fp=chrome#TestVLESS',
    `vmess://${vmessJson}`,
    `ss://${ssAuth}@ss.example.com:8388#TestSS`,
    'trojan://trpass@tr.example.com:443?sni=tr.example.com#TestTrojan',
    'anytls://atpass@at.example.com:443?fp=firefox#TestAnyTLS',
    'tuic://00000000-0000-0000-0000-000000000003:tuicpw@tu.example.com:443?congestion_control=bbr#TestTUIC'
  ].join('\n');
  const bulk = mod.parseBulkShareLinks(Buffer.from(multiLinks).toString('base64'));
  if (bulk.failed !== 0 || bulk.outbounds.length !== 7) {
    throw new Error(`7-protocol Base64 bulk parser failed: got ${bulk.outbounds.length} ok, ${bulk.failed} failed`);
  }
  console.log('[5] v1.2.0 7-protocol Base64 share-link parser (hy2/vless/vmess/ss/trojan/anytls/tuic): PASS');

  // v1.2.0: Route rule add/move/remove + Tailscale endpoint upsert preserving JSONC comments
  let rCfg = mod.addRouteRuleToConfig(FIXTURE_CONFIG, { domain_suffix: ['tailscale.com'], outbound: 'direct' }, 1);
  rCfg = mod.moveRouteRuleInConfig(rCfg, 1, 2);
  rCfg = mod.removeRouteRuleFromConfig(rCfg, 2);
  rCfg = mod.upsertTailscaleInConfig(rCfg, {
    tag: 'ts-ep', hostname: 'k90pm', stateDirectory: '/data/adb/box/sing-box/ts',
    taildropDirectory: '/sdcard/Download/Taildrop', authKey: '', systemInterface: false,
    acceptRoutes: true, tailnetDomain: 'example.ts.net'
  });
  if (!rCfg.includes('【1.15 新特性】') || !rCfg.includes('【保留路由内行注释】') || !rCfg.includes('【保留DNS内行注释】') || !mod.parseJsonc(rCfg).data.endpoints?.some((e) => e.tag === 'ts-ep')) {
    throw new Error('v1.2.0 route rule / Tailscale JSONC ops failed');
  }
  console.log('[6] v1.2.0 Route rules reorder & Tailscale endpoint lossless JSONC ops: PASS');

  // v1.2.0: Portable Node server API parity (profiles + sub/fetch + box4 CGNAT split)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-verify-'));
  const tmpBox = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-box4-'));
  fs.writeFileSync(path.join(tmpDir, 'config.json'), FIXTURE_CONFIG, 'utf8');
  fs.mkdirSync(path.join(tmpBox, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(tmpBox, 'scripts', 'box.config'), 'intranet=(0.0.0.0/8 10.0.0.0/8 100.0.0.0/8 127.0.0.0/8)\n', 'utf8');

  const mockSub = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Subscription-Userinfo': 'upload=100; download=200; total=1000; expire=1999999999' });
    res.end(Buffer.from(multiLinks).toString('base64'));
  });
  await new Promise((r) => mockSub.listen(19100, '127.0.0.1', r));
  const srv = spawn(process.execPath, ['server/server.mjs', '--dir', tmpDir, '--box-root', tmpBox, '--port', '19098'], { stdio: 'pipe' });
  await new Promise((r) => setTimeout(r, 700));
  try {
    const profRes = await (await fetch('http://127.0.0.1:19098/api/profiles/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'test-prof', content: FIXTURE_CONFIG })
    })).json();
    const listRes = await (await fetch('http://127.0.0.1:19098/api/profiles')).json();
    if (!profRes.ok || listRes.profiles?.length !== 1) throw new Error('server.mjs /api/profiles failed');

    const subRes = await (await fetch('http://127.0.0.1:19098/api/sub/fetch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:19100/sub', tag: 'R_test' })
    })).json();
    if (!subRes.ok || subRes.nodeCount !== 7 || subRes.format !== 'base64-links') throw new Error(`server.mjs /api/sub/fetch failed: ${JSON.stringify(subRes)}`);

    const b4Before = await (await fetch('http://127.0.0.1:19098/api/box4/extra')).json();
    const b4Fix = await (await fetch('http://127.0.0.1:19098/api/box4/fix-cgnat', { method: 'POST' })).json();
    const b4After = await (await fetch('http://127.0.0.1:19098/api/box4/extra')).json();
    if (!b4Before.hasTailscaleCgnatIssue || !b4Fix.ok || b4After.hasTailscaleCgnatIssue) throw new Error('server.mjs /api/box4/fix-cgnat failed');
    console.log('[7] v1.2.0 server.mjs API parity (/api/profiles, /api/sub/fetch, /api/box4/fix-cgnat): PASS');
  } finally {
    srv.kill();
    mockSub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpBox, { recursive: true, force: true });
  }

  if (useReal) {
    const srvReal = spawn(process.execPath, ['server/server.mjs', '--dir', REAL_DIR, '--port', '19099'], { stdio: 'pipe' });
    await new Promise((r) => setTimeout(r, 700));
    try {
      const chkOk = await (await fetch('http://127.0.0.1:19099/api/core/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: boxSynced })
      })).json();
      if (!chkOk.ok) throw new Error(`sing-box check failed: ${chkOk.output}`);
      console.log('[8] Real sing-box check:', chkOk.output, 'PASS');
    } finally {
      srvReal.kill();
    }
  }

  console.log('\nALL VERIFICATIONS PASSED!');
} finally {
  if (fs.existsSync(TMP_MOD)) fs.unlinkSync(TMP_MOD);
}
