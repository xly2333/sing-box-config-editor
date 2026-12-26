import React, { useEffect, useId, useState } from 'react';
import { parseIpv6Words } from '../core/analyzerHelpers';

export function fieldText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export const parseCsvList = (s: string) => s.split(/[,;\s]+/).filter(Boolean);
export const isPort = (s: string) => /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 65535;

function validController(s: string) {
  const match = /^(?:\[([^\]\s]+)\]|[^:/\s[\]]*):(\d+)$/.exec(s);
  return !!match && (!match[1] || !!parseIpv6Words(match[1])) && isPort(match[2]);
}

const units: Record<string, bigint> = {
  h: 3600000000000n, m: 60000000000n, s: 1000000000n, ms: 1000000n,
  us: 1000n, 'µs': 1000n, 'μs': 1000n, ns: 1n
};

function validInterval(s: string) {
  const part = /(\d+)(?:\.(\d+))?(ns|us|µs|μs|ms|s|m|h)/gy;
  let ns = 0n;
  while (part.lastIndex < s.length) {
    const match = part.exec(s);
    if (!match || match[1].length > 19) return false;
    const unit = units[match[3]];
    const fraction = (match[2] ?? '').slice(0, 19);
    ns += BigInt(match[1]) * unit + BigInt(fraction) * unit / 10n ** BigInt(fraction.length);
    if (ns > 9223372036854775807n) return false;
  }
  return ns > 0n;
}

function validMemory(s: string) {
  const match = /^(\d+(?:\.\d+)?)\s*([kmgtp]?)(i?)b$/i.exec(s);
  if (!match || (match[3] && !match[2])) return false;
  const exponent = 'kmgtp'.indexOf(match[2].toLowerCase()) + 1;
  const bytes = Number(match[1]) * (match[3] ? 1024 : 1000) ** (match[2] ? exponent : 0);
  return bytes >= 1 && bytes < 2 ** 63;
}

export function jsonNumber(raw: string): number | undefined {
  try {
    const n: unknown = JSON.parse(raw);
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  } catch { /* Incomplete or invalid JSON number. */ }
}

const checks = {
  port: [isPort, '端口须为 1–65535 的整数'],
  mtu: [isPort, 'MTU 须为 1–65535 的整数'],
  ports: [(s: string) => /^\d+(?:\s*[,;]\s*\d+|\s+\d+)*$/.test(s) && parseCsvList(s).every(isPort),
    '请用逗号分隔端口，每项须为 1–65535 的整数'],
  capacity: [(s: string) => /^\d+$/.test(s) && Number.isSafeInteger(Number(s)) && Number(s) > 0, '缓存容量须为正整数'],
  memory: [validMemory, '请填写正数和容量单位，如 400MB 或 1GiB'],
  interval: [validInterval, '请填写正时长，如 30m 或 1h30m'],
  controller: [validController, '请输入地址和端口（1–65535），如 127.0.0.1:9090 或 [::1]:9090'],
  number: [(s: string) => jsonNumber(s) !== undefined, '请输入有限的 JSON 数字']
} as const;

interface Props {
  kind: keyof typeof checks;
  label: string;
  value: unknown;
  placeholder?: string;
  optional?: boolean;
  onCommit: (value: string | number | number[] | undefined) => void;
}

// Text drafts keep malformed input distinguishable from an intentional clear.
export function CheckedInput({ kind, label, value, placeholder, optional, onCommit }: Props) {
  const current = Array.isArray(value) ? value.map(fieldText).join(', ') : fieldText(value);
  const [draft, setDraft] = useState(current);
  const [touched, setTouched] = useState(false);
  const id = useId();
  useEffect(() => { setDraft(current); setTouched(false); }, [current]);
  const [check, hint] = checks[kind];
  const raw = draft.trim();
  const valid = optional && draft === '' || check(raw);
  const error = !valid && (touched || value != null);
  function commit() {
    if (!valid || draft === current) return;
    const next = !raw ? undefined : kind === 'ports' ? parseCsvList(raw).map(Number)
      : ['capacity', 'mtu', 'port', 'number'].includes(kind) ? Number(raw) : raw;
    onCommit(next);
  }
  return (
    <div className="checked-input">
      <input className="input mono" aria-label={label} value={draft} placeholder={placeholder}
        inputMode={['capacity', 'port', 'mtu'].includes(kind) ? 'numeric' : 'text'}
        aria-invalid={error} aria-describedby={error ? id : undefined}
        onChange={e => { setDraft(e.target.value); setTouched(true); }}
        onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      {error && <span id={id} className="field-error" role="alert">{hint}</span>}
    </div>
  );
}
