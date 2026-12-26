export const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8(?=$|[\s"')])/;
export const bypassKeys = ['BYPASS_IPv4_LIST', 'BYPASS_IPV4', 'intranet'];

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

// Read only simple assignments. Never evaluate shell syntax. Keep offsets so
// comments and unrelated statements survive replacement of multi-line values.
function assignments(text: string, strict = false) {
  const re = /^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*/gm;
  const result = [];
  let m;
  while ((m = re.exec(text))) {
    const start = re.lastIndex, key = m[1];
    let quote = '', depth = 0, i = start;
    const array = text[start] === '(';
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '\\' && quote !== "'") { i++; continue; }
      if (quote) {
        if (quote === c) quote = '';
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === '#' && (i === start || /\s/.test(text[i - 1]))) {
        if (!depth) break;
        const nl = text.indexOf('\n', i);
        if (nl < 0) { i = text.length; break; }
        i = nl;
      } else if (c === '(') depth++;
      else if (c === ')' && depth) depth--;
      else if (c === '\n' && !depth) break;
    }
    if (depth || quote || i > text.length) {
      if (strict) throw new Error(`${key} 赋值未闭合，已取消修改`);
      break;
    }
    const raw = text.slice(start, i).trimEnd();
    const q = raw[0];
    const quoted = (q === '"' || q === "'") && raw.endsWith(q);
    const val = quoted ? raw.slice(1, -1) : raw;
    result.push({ key, start, end: start + raw.length, raw, array,
      value: quoted && q === '"' ? val.replace(/\\(["\\])/g, '$1') : val });
    re.lastIndex = i;
  }
  return result;
}

export function parseShellKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const { key, value } of assignments(text)) out[key] = value;
  for (const [key, value] of Object.entries(out)) out[key.toLowerCase()] ??= value;
  return out;
}

const VALID_APP_LIST_RE = /^[a-zA-Z0-9._: \t-]*$/;

export function validateBox4Setting(key: string, val: string | number | boolean): string {
  if (key === 'PROXY_MODE') {
    const mode = String(val).trim();
    if (!/^[0-3]$/.test(mode)) throw new Error(`非法的 PROXY_MODE 值: ${val}`);
    return mode;
  }
  if (key === 'PROXY_IPV6' || key === 'PERFORMANCE_MODE' || key === 'BLOCK_QUIC' || key === 'DNS_HIJACK_ENABLE' || key === 'APP_PROXY_ENABLE') {
    const b = parseBool(String(val).trim());
    const s = b === null ? '' : b ? '1' : '0';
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
      throw new Error(`${key} 仅允许包名、进程名以及空格或制表符`);
    }
    return `'${s}'`;
  }
  throw new Error(`不支持的 box4 参数: ${key}`);
}

export function replaceShellKVLine(txt: string, key: string, val: string | number | boolean): string {
  const formatted = validateBox4Setting(key, val);
  const hit = assignments(txt, true).reverse().find(a => a.key === key);
  if (hit && /[;|&`]|\$\(|\\\n/.test(hit.raw)) throw new Error(`${key} 含复杂表达式，无法安全替换`);
  const next = hit ? txt.slice(0, hit.start) + formatted + txt.slice(hit.end)
    : txt.trimEnd() + `\n${key}=${formatted}\n`;
  if (parseShellKeyValues(next)[key] !== formatted.replace(/^['"]|['"]$/g, '')) {
    throw new Error(`${key} 回读校验失败`);
  }
  return next;
}

const splitRange = '100.0.0.0/10 100.128.0.0/9';

export function splitCgnat(value: string) {
  return value.replace(new RegExp(CGNAT8_RE.source, 'g'), (_, left) => left + splitRange);
}

function rangeValues(text: string, strict = false) {
  return assignments(text, strict).filter(a => bypassKeys.includes(a.key));
}

function withoutComments(value: string) {
  return value.replace(/(^|\s)#[^\n]*/g, '$1');
}

export function bypassRanges(text: string) {
  return rangeValues(text).map(a => a.array ? withoutComments(a.raw) : a.value).join(' ');
}

export function rewriteBox4CgnatText(txt: string): string {
  let next = txt;
  for (const a of rangeValues(txt, true).reverse()) {
    if (!CGNAT8_RE.test(a.raw)) continue;
    let value: string;
    if (a.array) {
      value = a.raw.replace(/(^|\s)#[^\n]*|(["'])100\.0\.0\.0\/8\2|100\.0\.0\.0\/8/g,
        (token, comment, quote, index, input) => {
          if (comment !== undefined) return token;
          if (quote) return `${quote}100.0.0.0/10${quote} ${quote}100.128.0.0/9${quote}`;
          return /[\s(]/.test(input[index - 1]) && /[\s)]/.test(input[index + token.length]) ? splitRange : token;
        });
    } else {
      value = splitCgnat(a.raw);
      if (!/^['"]/.test(a.raw)) {
        if (!/^[0-9./\s]+$/.test(a.raw)) throw new Error('无法安全拆分复杂旁路网段');
        value = `"${value}"`;
      }
    }
    next = next.slice(0, a.start) + value + next.slice(a.end);
  }
  if (CGNAT8_RE.test(bypassRanges(next))) throw new Error('拆分后仍存在 100.0.0.0/8，已取消写入');
  return next;
}

export function parseNum(v?: string): number | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseBool(v?: string): boolean | null {
  if (!v) return null;
  const low = v.trim().toLowerCase();
  if (low === 'true' || low === '1' || low === 'enable' || low === 'yes') return true;
  if (low === 'false' || low === '0' || low === 'disable' || low === 'no') return false;
  return null;
}

export function cleanProfileName(s: string): string {
  return String(s || '').trim().replace(/[/\\]/g, '_').replace(/\.\./g, '').replace(/\.json$/i, '').trim();
}

let backupSeq = 0;
export function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${String(d.getMilliseconds()).padStart(3, '0')}-${++backupSeq}`;
}


export async function backupFile(abs: string, dir: string, label: string, required = false): Promise<string | null> {
  const name = `${label.replace(/[\\/]/g, '_')}.${timestamp()}.bak`;
  const dest = sq(`${dir}/${name}`);
  const src = sq(abs);
  const r = await ksuExec(
    `if [ ! -f ${src} ]; then [ -e ${src} ] && exit 1; echo MISSING; exit 0; fi; ` +
    `[ ! -L ${sq(dir)} ] && ` +
    `mkdir -p ${sq(dir)} && (set -C; : > ${dest}) && cp ${src} ${dest}`
  );
  if (r.errno === 0 && r.stdout.trim() === 'MISSING') {
    if (required) throw new Error('源文件已消失，已取消写入');
    return null;
  }
  if (r.errno !== 0) throw new Error(`备份失败，已取消写入（${r.errno}）${r.stderr}`);
  // Retention is best-effort and must never hide the copy's exit status.
  await ksuExec(`ls -1t ${sq(dir)} | tail -n +31 | while IFS= read -r f; do case "$f" in *.bak) rm -f ${sq(dir)}/"$f";; esac; done`)
    .catch(() => {});
  return name;
}
