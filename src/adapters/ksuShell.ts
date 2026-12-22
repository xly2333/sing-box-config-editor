import { CGNAT8_RE } from './bridge';

declare global {
  interface Window {
    ksu?: {
      exec: (cmd: string, options: string, callbackName: string) => void;
      toast?: (msg: string) => void;
      fullScreen?: (enable: boolean) => void;
    };
    [key: string]: any;
  }
}

let cbSeq = 0;

export function ksuExec(
  cmd: string,
  options: Record<string, any> = {},
  timeoutMs = 30000
): Promise<{ errno: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!window.ksu || typeof window.ksu.exec !== 'function') {
      reject(new Error('KernelSU JS API 不可用'));
      return;
    }
    const cbName = `__sbe_ksu_cb_${Date.now()}_${++cbSeq}`;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { delete window[cbName]; } catch { window[cbName] = undefined; }
      reject(new Error(`KernelSU 命令超时 (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    window[cbName] = (errno: number, stdout: string, stderr: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { delete window[cbName]; } catch { window[cbName] = undefined; }
      resolve({ errno: Number(errno), stdout: stdout || '', stderr: stderr || '' });
    };
    try {
      window.ksu.exec(cmd, JSON.stringify(options), cbName);
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        delete window[cbName];
        reject(e);
      }
    }
  });
}

export function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToUtf8(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return '';
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function parseShellKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let val = m[2].trim();
    if (val.startsWith('"') || val.startsWith("'")) {
      const q = val[0];
      let endIdx = -1;
      for (let i = 1; i < val.length; i++) {
        if (val[i] === q && (q === "'" || val[i - 1] !== '\\')) {
          endIdx = i;
          break;
        }
      }
      if (endIdx !== -1) val = val.slice(1, endIdx);
      if (q === '"') val = val.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      const hashIdx = val.indexOf('#');
      if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
    }
    const key = m[1];
    out[key] = val;
    const low = key.toLowerCase();
    // Do not overwrite an existing exact-case key with a lowercased alias (e.g. PROXY_MODE vs proxy_mode)
    if (!(low in out)) out[low] = val;
  }
  return out;
}

const VALID_APP_LIST_RE = /^[a-zA-Z0-9._\-\s,]*$/;

export function validateBox4Setting(key: string, val: string | number | boolean): string {
  if (key === 'PROXY_MODE') {
    const n = Number(val);
    if (![0, 1, 2, 3].includes(n)) throw new Error(`非法的 PROXY_MODE 值: ${val}`);
    return String(n);
  }
  if (key === 'PROXY_IPV6' || key === 'PERFORMANCE_MODE' || key === 'BLOCK_QUIC' || key === 'DNS_HIJACK_ENABLE' || key === 'APP_PROXY_ENABLE') {
    const s = typeof val === 'boolean' ? (val ? '1' : '0') : String(val).trim();
    if (s !== '0' && s !== '1') throw new Error(`非法的开关值 ${key}=${val}`);
    return s;
  }
  if (key === 'APP_PROXY_MODE') {
    const s = String(val).trim().toLowerCase();
    if (s !== 'blacklist' && s !== 'whitelist') throw new Error(`非法的 APP_PROXY_MODE: ${val}`);
    return `"${s}"`;
  }
  if (key === 'BYPASS_APPS_LIST' || key === 'PROXY_APPS_LIST') {
    const s = String(val ?? '').trim();
    if (/[\r\n$`\\";|&<>]/.test(s) || !VALID_APP_LIST_RE.test(s)) {
      throw new Error(`${key} 包含非法字符，仅允许包名与空格`);
    }
    return `'${s}'`;
  }
  throw new Error(`不支持的 box4 参数: ${key}`);
}

export function replaceShellKVLine(txt: string, key: string, val: string | number | boolean): string {
  const formatted = validateBox4Setting(key, val);
  const re = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`, 'm');
  if (re.test(txt)) return txt.replace(re, (_m, p1) => `${p1}${formatted}`);
  return txt.replace(/\s*$/, '') + `\n${key}=${formatted}\n`;
}

export function rewriteBox4CgnatText(txt: string): string {
  const lines = txt.replace(/\r\n/g, '\n').split('\n');
  let inIntranet = false;
  return lines.map((line) => {
    const trim = line.trim();
    if (trim.startsWith('#')) return line;
    if (/^\s*(?:export\s+)?intranet=\(/.test(line)) inIntranet = true;
    const shouldTouch = inIntranet || /^\s*(?:export\s+)?(?:BYPASS_IPv4_LIST|BYPASS_IPV4)\s*=/.test(line);
    let out = line;
    if (shouldTouch && CGNAT8_RE.test(line)) {
      out = line.replace(CGNAT8_RE, (_m, p1, p2) => {
        if (inIntranet && (p1 === '"' || p1 === "'") && p2 === p1) {
          return `${p1}100.0.0.0/10${p2} ${p1}100.128.0.0/9${p2}`;
        }
        return `${p1}100.0.0.0/10 100.128.0.0/9${p2}`;
      });
    }
    if (inIntranet && line.includes(')')) inIntranet = false;
    return out;
  }).join('\n');
}

export function parseNum(v?: string): number | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseBool(v?: string): boolean | null {
  if (!v) return null;
  const low = v.toLowerCase();
  if (low === 'true' || low === '1' || low === 'enable' || low === 'yes') return true;
  if (low === 'false' || low === '0' || low === 'disable' || low === 'no') return false;
  return null;
}

export function cleanProfileName(s: string): string {
  return String(s || '').trim().replace(/[/\\]/g, '_').replace(/\.\./g, '').replace(/\.json$/i, '').trim();
}

export function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
