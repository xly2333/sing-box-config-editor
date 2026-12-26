import React, { useEffect, useState } from 'react';

export function unsigned(value: string, max: number, min = 0) {
  return /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;
}

export const validPort = (value: string) => unsigned(value, 65535, 1);

export function validRange(value: string, single = false) {
  const ends = value.split(':');
  if (ends.length === 1) return single && validPort(value);
  return ends.length === 2 && ends.every(validPort) && Number(ends[0]) <= Number(ends[1]);
}

const nanos: Record<string, number> = {
  ns: 1, us: 1e3, 'µs': 1e3, 'μs': 1e3, ms: 1e6, s: 1e9, m: 6e10, h: 36e11, d: 864e11
};

export function validDuration(input: string) {
  const unit = /(\d+(?:\.\d+)?|\.\d+)(ns|us|µs|μs|ms|s|m|h|d)/y;
  let total = 0;
  while (unit.lastIndex < input.length) {
    const part = unit.exec(input);
    if (!part) return false;
    total += Math.floor(Number(part[1]) * nanos[part[2]]);
  }
  return total > 0 && total < 2 ** 63;
}

const checks = {
  duration: [validDuration, '请输入正时间间隔，如 48h 或 300ms'],
  mark: [(v: string) => unsigned(v, 0xffffffff), '标记须为 0–4294967295 的整数'],
  tolerance: [(v: string) => unsigned(v, 65535), '容差须为 0–65535 的整数'],
  port: [validPort, '端口须为 1–65535 的整数']
} as const;

// Keep incomplete values local. A cleared optional field removes the JSON key.
export function RuleInput({ label, kind, value, onCommit, placeholder, style, title }: {
  label: string;
  kind: keyof typeof checks;
  value: unknown;
  onCommit: (value: number | string | undefined) => void;
  placeholder?: string;
  style?: React.CSSProperties;
  title?: string;
}) {
  const current = String(value ?? '');
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const [valid, message] = checks[kind];
  const text = draft.trim();
  const error = !!text && !valid(text);
  return <>
    <input aria-label={label} className="input mono" inputMode={kind === 'duration' ? 'text' : 'numeric'}
      aria-invalid={error} title={title} placeholder={placeholder} style={style}
      value={draft} onChange={e => setDraft(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(current);
      }}
      onBlur={() => {
        if (error) return;
        setDraft(text);
        if (current !== text) onCommit(!text ? undefined : kind === 'duration' ? text : Number(text));
      }} />
    {error && <span role="alert" className="muted">{message}</span>}
  </>;
}

export function useRuleFilter(count: number) {
  const [filter, setFilter] = useState('');
  useEffect(() => { if (count <= 8) setFilter(''); }, [count]);
  return [count > 8 ? filter : '', setFilter] as const;
}
