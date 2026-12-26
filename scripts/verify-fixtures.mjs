import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

export const ROOT = process.cwd();
export const REAL_DIR = process.argv[2] || process.env.SINGBOX_DIR || '';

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

export function readZipSingleEntry(zipPath, targetEntry) {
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

export function runCoreCheckInTemp(singBoxExe, cfgText, companionFiles = {}, windowsFallback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-corechk-'));
  try {
    fs.mkdirSync(path.join(dir, 'source'), { recursive: true });
    for (const tag of ['block', 'direct', 'proxy']) {
      fs.writeFileSync(path.join(dir, 'source', `${tag}.json`), JSON.stringify({ version: 1, rules: [] }), 'utf8');
    }
    for (const [rel, content] of Object.entries(companionFiles)) {
      if (!/^source\/[^/\\:]+\.json$/i.test(rel)) throw new Error('Invalid companion path');
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, content, 'utf8');
    }
    // Strip Linux-only ebpf inbound ONLY when validating on Windows sing-box.exe if kernel build rejects ebpf on Win32
    const cfgFile = path.join(dir, 'config.check.json');
    fs.writeFileSync(cfgFile, cfgText, 'utf8');
    const check = () => execFileSync(singBoxExe, ['check', '-D', dir, '-c', cfgFile, '--disable-color'],
      { stdio: 'pipe', timeout: 30000 });
    const failed = (e, stage) => ({ ok: false, error: stage + ' check exited ' + (e.status ?? e.code ?? 'abnormally') });
    try {
      check();
      return { ok: true, note: 'native' };
    } catch (e) {
      const msg = [e.stdout, e.stderr].join('\n');
      const unsupported = /(?:unknown|unsupported) inbound type:?\s*["']?ebpf\b|\bebpf(?: inbound)? (?:is )?(?:not supported|unsupported) (?:on|for) windows\b/i;
      if (process.platform !== 'win32' || !unsupported.test(msg) || typeof windowsFallback !== 'function') {
        return failed(e, 'native');
      }
      const fallback = windowsFallback(cfgText);
      if (fallback === cfgText) return failed(e, 'unchanged');
      fs.writeFileSync(cfgFile, fallback, 'utf8');
      try {
        check();
        return { ok: true, note: 'win32-ebpf-substituted' };
      } catch (retry) {
        return failed(retry, 'Windows TUN');
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

export { FIXTURE_CONFIG };
