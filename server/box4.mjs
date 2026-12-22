import fs from 'node:fs';
import path from 'node:path';
import { isWindows } from './fs-utils.mjs';

export const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')])/;
const CGNAT8_QUOTED_RE = /(["'])100\.0\.0\.0\/8(["'])/g;
const CGNAT8_GLOBAL_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')]) /g;
const SAFE_APP_LIST_RE = /^[A-Za-z0-9._: \t-]*$/;

export const ALLOWED_BOX4_KEYS = new Set([
  'PROXY_MODE', 'PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC',
  'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE', 'APP_PROXY_MODE',
  'BYPASS_APPS_LIST', 'PROXY_APPS_LIST'
]);

export function parseShellKV(content) {
  const out = {};
  const lines = String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('[')) continue;
    line = line.replace(/^export\s+/, '').trim();
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if (v.startsWith('"') || v.startsWith("'")) {
      const q = v[0];
      let buf = '';
      let closed = false;
      let j = 1;
      for (;;) {
        for (; j < v.length; j++) {
          const ch = v[j];
          if (q === '"' && ch === '\\' && j + 1 < v.length) {
            buf += v[++j];
            continue;
          }
          if (ch === q) { closed = true; break; }
          buf += ch;
        }
        if (closed || i + 1 >= lines.length) break;
        buf += ' ';
        v = lines[++i];
        j = 0;
      }
      out[k] = buf.trim();
    } else {
      const hi = v.indexOf('#');
      if (hi >= 0) v = v.slice(0, hi).trim();
      out[k] = v;
    }
  }
  return out;
}

export function formatValidatedBox4Value(key, val) {
  if (key === 'PROXY_MODE') {
    const n = Number(String(val).trim());
    if (!Number.isInteger(n) || n < 0 || n > 3) {
      throw Object.assign(new Error(`invalid PROXY_MODE: ${val}`), { statusCode: 400 });
    }
    return String(n);
  }
  if (['PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC', 'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE'].includes(key)) {
    if (typeof val === 'boolean') return val ? '1' : '0';
    if (typeof val === 'number') return val ? '1' : '0';
    const s = String(val).trim().toLowerCase();
    if (s === '1' || s === 'true') return '1';
    if (s === '0' || s === 'false') return '0';
    throw Object.assign(new Error(`invalid boolean value for ${key}: ${val}`), { statusCode: 400 });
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

export function replaceShellKVLine(txt, key, formatted) {
  const escKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(\\s*(?:export\\s+)?${escKey}\\s*=).*$`, 'gm');
  if (re.test(txt)) {
    re.lastIndex = 0;
    return txt.replace(re, (_, prefix) => `${prefix}${formatted}`);
  }
  return txt.replace(/\s*$/, '') + `\n${key}=${formatted}\n`;
}

export function rewriteCgnatInBox4Text(txt) {
  const lines = String(txt || '').split('\n');
  let inTarget = false;
  const gRe = new RegExp(CGNAT8_RE.source, 'g');
  for (let i = 0; i < lines.length; i++) {
    const trim = lines[i].trim();
    if (trim.startsWith('#')) continue;
    if (trim.includes('BYPASS_IPv4_LIST=') || trim.includes('BYPASS_IPV4=') || trim.startsWith('intranet=')) {
      inTarget = true;
    }
    if (inTarget && CGNAT8_RE.test(lines[i])) {
      let ln = lines[i].replace(CGNAT8_QUOTED_RE, (_, q1, q2) => `${q1}100.0.0.0/10${q2} ${q1}100.128.0.0/9${q2}`);
      ln = ln.replace(gRe, (_, p1, p2) => `${p1}100.0.0.0/10 100.128.0.0/9${p2}`);
      lines[i] = ln;
    }
    if (inTarget) {
      const qCount = (trim.match(/"/g) || []).length;
      if (trim.includes(')') || (qCount % 2 === 0 && !trim.endsWith('\\'))) {
        if (!(trim.startsWith('intranet=') && !trim.includes(')'))) inTarget = false;
      }
    }
  }
  return lines.join('\n');
}

export function resolveBoxRoot(workDir, explicitBoxRoot) {
  const cands = [
    explicitBoxRoot,
    !isWindows() ? path.dirname(workDir) : '',
    !isWindows() ? '/data/adb/box' : '',
    !isWindows() ? '/data/adb/box4' : ''
  ].filter(Boolean);
  for (const b of cands) {
    for (const probe of ['scripts/box.service', 'settings.ini', 'scripts/box.config', 'scripts/tproxy.conf']) {
      if (fs.existsSync(path.join(b, probe))) return b;
    }
  }
  return explicitBoxRoot || (!isWindows() ? path.dirname(workDir) : '');
}

export function detectBox4Info(workDir, explicitBoxRoot) {
  if (isWindows() && !explicitBoxRoot) return null;
  const br = resolveBoxRoot(workDir, explicitBoxRoot);
  if (!br) return null;
  const m = {};
  let variant = 'box4magisk', cfgFile = '';
  for (const p of [
    { fp: path.join(br, 'scripts', 'tproxy.conf'), vr: 'box4magisk' },
    { fp: path.join(br, 'scripts', 'box.config'), vr: 'box4magisk' },
    { fp: path.join(br, 'settings.ini'), vr: 'bfr' }
  ]) {
    if (fs.existsSync(p.fp)) {
      if (!cfgFile) { cfgFile = p.fp; variant = p.vr; }
      for (const [k, val] of Object.entries(parseShellKV(fs.readFileSync(p.fp, 'utf8')))) {
        if (!(k in m)) m[k] = val;
      }
    }
  }
  if (!cfgFile) return null;
  const rawMode = m.PROXY_MODE !== undefined && m.PROXY_MODE !== '' ? Number(m.PROXY_MODE) : null;
  const method = m.proxy_method
    ? m.proxy_method.toUpperCase()
    : rawMode === 2 ? 'REDIRECT' : rawMode === 3 ? 'CORE' : 'TPROXY';
  const tp = Number(m.tproxy_port || m.PROXY_TCP_PORT) || null;
  const rp = Number(m.redir_port || m.REDIR_PORT) || null;
  const isTruthy = (v) => ['1', 'true'].includes(String(v || '').trim().toLowerCase());
  const iv6 = m.PROXY_IPV6 !== undefined ? isTruthy(m.PROXY_IPV6) : m.ipv6 !== undefined ? isTruthy(m.ipv6) : null;
  let proxyMode = (m.proxy_mode || '').toLowerCase();
  if (!proxyMode) {
    proxyMode = (isTruthy(m.APP_PROXY_ENABLE) ? (m.APP_PROXY_MODE || 'blacklist') : 'blacklist').toLowerCase();
  }
  return {
    variant,
    configFile: cfgFile,
    binName: m.bin_name || m.BIN_NAME || 'sing-box',
    proxyMode,
    proxyMethod: method,
    rawProxyModeNum: Number.isFinite(rawMode) ? rawMode : null,
    tproxyPort: tp,
    redirPort: rp,
    tunDevice: m.tun_device || 'tun0',
    ipv6: iv6,
    raw: m
  };
}

export function locateBox4Cgnat(boxRoot) {
  if (!boxRoot) return null;
  for (const fn of ['tproxy.conf', 'box.config']) {
    const fp = path.join(boxRoot, 'scripts', fn);
    if (fs.existsSync(fp)) {
      const txt = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      const kv = parseShellKV(txt);
      const mArr = /^\s*intranet=\(([^)]*)\)/m.exec(txt);
      const v4 = kv.BYPASS_IPv4_LIST || kv.BYPASS_IPV4 || (mArr ? mArr[1].trim().replace(/\s+/g, ' ') : '');
      if (v4 || fn === 'tproxy.conf') return { fp, txt, kv, v4 };
    }
  }
  return null;
}

export { CGNAT8_GLOBAL_RE };
