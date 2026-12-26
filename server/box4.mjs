import fs from 'node:fs';
import path from 'node:path';
import { decodeText, isWindows, normalizeLF, readBytes, resolveSafeFilePath } from './fs-utils.mjs';
import { bypassValues, parseShellKV } from './shell-values.mjs';

export { CGNAT8_RE, CGNAT8_GLOBAL_RE, parseShellKV, replaceShellKVLine, rewriteCgnatInBox4Text } from './shell-values.mjs';

const SAFE_APP_LIST_RE = /^[A-Za-z0-9._: \t-]*$/;

export const ALLOWED_BOX4_KEYS = new Set([
  'PROXY_MODE', 'PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC',
  'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE', 'APP_PROXY_MODE',
  'BYPASS_APPS_LIST', 'PROXY_APPS_LIST'
]);

export function flagValue(val) {
  if (!['number', 'boolean', 'string'].includes(typeof val)) return null;
  const s = String(val).trim().toLowerCase();
  if (s === '1' || s === 'true') return true;
  if (s === '0' || s === 'false') return false;
  return null;
}

export function modeValue(val) {
  if (!['number', 'string'].includes(typeof val) || !/^\+?0*[0-3]$/.test(String(val).trim())) return null;
  return Number(val);
}

export function formatValidatedBox4Value(key, val) {
  if (key === 'PROXY_MODE') {
    const n = modeValue(val);
    if (n === null) throw Object.assign(new Error('invalid PROXY_MODE'), { statusCode: 400 });
    return String(n);
  }
  if (['PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC', 'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE'].includes(key)) {
    const flag = flagValue(val);
    if (flag !== null) return flag ? '1' : '0';
    throw Object.assign(new Error(`invalid boolean value for ${key}`), { statusCode: 400 });
  }
  if (key === 'APP_PROXY_MODE') {
    const s = String(val || '').trim().toLowerCase();
    if (s !== 'blacklist' && s !== 'whitelist') {
      throw Object.assign(new Error(`invalid APP_PROXY_MODE: ${s}`), { statusCode: 400 });
    }
    return `"${s}"`;
  }
  if (key === 'BYPASS_APPS_LIST' || key === 'PROXY_APPS_LIST') {
    const s = String(val ?? '').trim();
    if (/[\r\n]/.test(s) || !SAFE_APP_LIST_RE.test(s)) {
      throw Object.assign(new Error(`invalid characters in ${key}`), { statusCode: 400 });
    }
    return `"${s}"`;
  }
  throw Object.assign(new Error(`disallowed box4 key: ${key}`), { statusCode: 400 });
}

export function resolveBoxRoot(workDir, explicitBoxRoot) {
  return explicitBoxRoot ? path.resolve(explicitBoxRoot) : isWindows() ? '' : path.dirname(workDir);
}

export function appProxyMode(kv) {
  return (kv.proxy_mode || kv.APP_PROXY_MODE || 'blacklist').trim().toLowerCase();
}

export function locateBox4Cgnat(root) {
  if (!root) return null;
  const files = [], origins = new Map(), kv = Object.create(null);
  for (const rel of ['scripts/tproxy.conf', 'scripts/box.config', 'settings.ini']) {
    const fp = resolveSafeFilePath(root, rel);
    if (!fs.existsSync(fp)) continue;
    const original = readBytes(fp);
    const txt = normalizeLF(decodeText(original));
    const file = { fp, txt, original, v4: bypassValues(txt) };
    files.push(file);
    for (const [key, value] of Object.entries(parseShellKV(txt))) {
      if (origins.has(key)) continue;
      kv[key] = value;
      origins.set(key, file);
    }
  }
  if (!files.length) return null;
  if (kv.PROXY_IPV6 === undefined && kv.ipv6 !== undefined) kv.PROXY_IPV6 = kv.ipv6;
  if (kv.APP_PROXY_MODE === undefined && /^(blacklist|whitelist)$/i.test(kv.proxy_mode)) {
    kv.APP_PROXY_MODE = kv.proxy_mode.toLowerCase();
  }
  return { ...files[0], files, origins, kv, v4: files.map(f => f.v4).filter(Boolean).join(' ') };
}

export function detectBox4Info(workDir, explicitBoxRoot) {
  const loc = locateBox4Cgnat(resolveBoxRoot(workDir, explicitBoxRoot));
  if (!loc) return null;
  const { fp: cfgFile, kv: m } = loc;
  const variant = cfgFile.endsWith('settings.ini') ? 'bfr' : 'box4magisk';
  const rawMode = modeValue(m.PROXY_MODE);
  const method = m.proxy_method
    ? m.proxy_method.toUpperCase()
    : rawMode === 2 ? 'REDIRECT' : rawMode === 3 ? 'CORE' : 'TPROXY';
  const tp = Number(m.tproxy_port || m.PROXY_TCP_PORT) || null;
  const rp = Number(m.redir_port || m.REDIR_PORT) || null;
  const iv6 = flagValue(m.PROXY_IPV6);
  return {
    variant,
    configFile: cfgFile,
    binName: m.bin_name || m.BIN_NAME || 'sing-box',
    proxyMode: appProxyMode(m),
    proxyMethod: method,
    rawProxyModeNum: Number.isFinite(rawMode) ? rawMode : null,
    tproxyPort: tp,
    redirPort: rp,
    tunDevice: m.tun_device || 'tun0',
    ipv6: iv6,
    raw: m
  };
}
