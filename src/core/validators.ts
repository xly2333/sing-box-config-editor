import type { SubscriptionMeta } from './types';

export function isPort(v: number): boolean {
  return Number.isInteger(v) && v >= 1 && v <= 65535;
}

export function parsePort(raw: string | number | undefined | null): number | null {
  if (typeof raw === 'number') return isPort(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return isPort(n) ? n : null;
}

const DURATION_UNITS_BASE: Record<string, bigint> = {
  h: 3600000000000n,
  m: 60000000000n,
  s: 1000000000n,
  ms: 1000000n,
  us: 1000n,
  'µs': 1000n,
  'μs': 1000n,
  ns: 1n
};

const DURATION_UNITS_DAYS: Record<string, bigint> = {
  ...DURATION_UNITS_BASE,
  d: 86400000000000n
};

const MAX_INT64_NS = 9223372036854775807n;

export function validDuration(raw: string, opts?: { allowDays?: boolean }): boolean {
  if (!raw) return false;
  const units = opts?.allowDays ? DURATION_UNITS_DAYS : DURATION_UNITS_BASE;
  const unitGroup = opts?.allowDays ? 'ns|us|µs|μs|ms|s|m|h|d' : 'ns|us|µs|μs|ms|s|m|h';
  const part = new RegExp(`(\\d+(?:\\.\\d+)?|\\.\\d+)(${unitGroup})`, 'gy');
  let ns = 0n;
  while (part.lastIndex < raw.length) {
    const match = part.exec(raw);
    if (!match) return false;
    const [wholeRaw, fracRaw = ''] = match[1].split('.');
    const whole = wholeRaw || '0';
    if (whole.length > 19) return false;
    const unit = units[match[2]];
    if (!unit) return false;
    const fraction = fracRaw.slice(0, 19);
    ns += BigInt(whole) * unit + (fraction ? (BigInt(fraction) * unit) / (10n ** BigInt(fraction.length)) : 0n);
    if (ns > MAX_INT64_NS) return false;
  }
  return ns > 0n;
}

export function splitHostPort(raw: string): { host: string; port?: number } | null {
  const addr = raw.trim();
  if (!addr) return null;
  const br = /^\[([^\]]+)\](?::(\d+))?$/.exec(addr);
  if (br) {
    if (!br[2]) return { host: br[1] };
    const p = parsePort(br[2]);
    return p !== null ? { host: br[1], port: p } : null;
  }
  const firstColon = addr.indexOf(':');
  const lastColon = addr.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const p = parsePort(addr.slice(lastColon + 1));
    if (p !== null) return { host: addr.slice(0, lastColon), port: p };
  }
  return { host: addr };
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function parseSubscriptionUserinfo(headerLine: string): SubscriptionMeta | null {
  const m: SubscriptionMeta = {};
  for (const key of ['upload', 'download', 'total', 'expire'] as const) {
    const match = new RegExp(`${key}\\s*=\\s*(\\d+)`, 'i').exec(headerLine);
    if (match) m[key] = Number(match[1]);
  }
  return Object.keys(m).length > 0 ? m : null;
}
