import fs from 'node:fs';
import path from 'node:path';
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
      { "rule_set": ["direct"], "server": "alidns-quic" },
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
      { "action": "sniff" },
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
      contents: "export * from './src/core/analyzer.ts'; export * from './src/core/presets.ts'; export * from './src/core/jsonc.ts'; export * from './src/core/diff.ts';",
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
  if (ana.expandedRuleSets.length !== 9) throw new Error(`Expected 9 expanded rule_sets, got ${ana.expandedRuleSets.length}`);
  if (ana.issues.some((i) => i.severity === 'error')) throw new Error('Unexpected lint errors');
  if (!ana.clashModes.includes('AllowAds')) throw new Error('Failed to discover custom AllowAds clash_mode');
  console.log('[1] Analyze & 1.14 batch rule_set expansion: PASS');

  const fixed = mod.fixShadowedRouteFinal(rawCfg);
  for (const marker of ['【1.15 新特性】', '【开启 IPv6】', '【修正】']) {
    if (!fixed.includes(marker)) throw new Error(`Lost JSONC comment: ${marker}`);
  }
  if (mod.analyzeConfig(fixed, null).issues.some((i) => i.id === 'shadow-route-final')) {
    throw new Error('shadow-route-final not fixed');
  }
  console.log('[2] Lossless JSONC comment preservation & diff:', mod.computeLineDiff(rawCfg, fixed, 2).length, 'lines PASS');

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
  if (!mod.analyzeConfig(rawCfg, fakeBox4).issues.some((i) => i.id === 'box4-missing-tproxy')) {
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

  const hy2 = mod.parseShareLink('hysteria2://pass123@example.com:443/?sni=example.com&obfs=salamander&obfs-password=obfspw#TestHY2');
  if (hy2.error || hy2.outbound?.type !== 'hysteria2' || hy2.outbound?.obfs?.type !== 'salamander') {
    throw new Error('Share link parser failed');
  }
  console.log('[5] Share-link parser: PASS');

  if (useReal) {
    const srv = spawn(process.execPath, ['server/server.mjs', '--dir', REAL_DIR, '--port', '19099'], { stdio: 'pipe' });
    await new Promise((r) => setTimeout(r, 900));
    try {
      const chkOk = await (await fetch('http://127.0.0.1:19099/api/core/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: boxSynced })
      })).json();
      if (!chkOk.ok) throw new Error(`sing-box check failed: ${chkOk.output}`);
      console.log('[6] Real sing-box check:', chkOk.output, 'PASS');
    } finally {
      srv.kill();
    }
  }

  console.log('\nALL VERIFICATIONS PASSED!');
} finally {
  if (fs.existsSync(TMP_MOD)) fs.unlinkSync(TMP_MOD);
}
