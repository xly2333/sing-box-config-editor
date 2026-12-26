import { httpError, normalizeLF } from './fs-utils.mjs';

const ranges = new Set(['BYPASS_IPv4_LIST', 'BYPASS_IPV4', 'intranet']);
export const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8(?=$|[\s"')])/;
export const CGNAT8_GLOBAL_RE = new RegExp(CGNAT8_RE.source, 'g');
const split = '100.0.0.0/10 100.128.0.0/9';
const invalid = () => { throw httpError(400, 'Shell 赋值未闭合或无法安全改写'); };

// 记录完整赋值及每个数组元素的偏移。只读取字面值，不求值或执行 Shell。
export function assignments(text) {
  const entries = [];
  const head = /^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*/my;
  let i = 0;
  const skipLine = () => { const n = text.indexOf('\n', i); i = n < 0 ? text.length : n + 1; };
  while (i < text.length) {
    head.lastIndex = i;
    const match = head.exec(text);
    if (!match) { skipLine(); continue; }
    i = head.lastIndex;
    const start = i, array = text[i] === '(', words = [];
    const prefixEnd = match.index + match[0].lastIndexOf(match[1]);
    if (array) i++;
    let closed = !array;
    while (i < text.length) {
      if (text[i] === '\n' && !array) break;
      if (/\s/.test(text[i])) { i++; continue; }
      if (text[i] === '#') {
        if (!array) break;
        skipLine(); continue;
      }
      if (array && text[i] === ')') { i++; closed = true; break; }
      if (text.startsWith('\\\n', i)) { i += 2; continue; }
      const pos = i;
      let quote = '', value = '';
      while (i < text.length) {
        const c = text[i];
        if (!quote && (/\s/.test(c) || (array && c === ')'))) break;
        i++;
        if (c === '\\' && quote !== "'") {
          if (i === text.length) invalid();
          if (text[i] !== '\n') {
            if (quote && !/["\\$`]/.test(text[i])) value += '\\';
            value += text[i];
          }
          i++; continue;
        }
        if (quote && c === quote) { quote = ''; continue; }
        if (!quote && (c === "'" || c === '"')) { quote = c; continue; }
        value += c;
      }
      if (quote) invalid();
      words.push({ start: pos, end: i, value });
    }
    if (!closed) invalid();
    const end = array ? i : words.at(-1)?.end ?? start;
    const value = words.map(w => w.value).join(' ').replace(/\n/g, ' ').trim();
    entries.push({ key: match[1], prefixEnd, start, end, array, words, value });
    skipLine();
  }
  return entries;
}

export function parseShellKV(content) {
  return Object.fromEntries(assignments(normalizeLF(content)).map(a => [a.key, a.value]));
}

export function replaceShellKVLine(source, key, formatted) {
  let text = normalizeLF(source);
  const matches = assignments(text).filter(a => a.key === key);
  if (!matches.length) return text + (text.endsWith('\n') ? '' : '\n') + `${key}=${formatted}\n`;
  for (const a of matches.reverse()) {
    if (a.array || a.words.length > 1 || /[;&|]/.test(text.slice(a.start, a.end))) invalid();
    const suffix = text.slice(a.end);
    text = text.slice(0, a.prefixEnd) + key + '=' + formatted + (suffix.startsWith('#') ? ' ' : '') + suffix;
  }
  if (parseShellKV(text)[key] !== formatted.replace(/^"|"$/g, '')) invalid();
  return text;
}

export function bypassValues(text) {
  return assignments(text).filter(a => ranges.has(a.key)).map(a => a.value).join(' ');
}

export function rewriteCgnatInBox4Text(source) {
  const text = normalizeLF(source);
  const edits = [];
  for (const a of assignments(text)) {
    if (!ranges.has(a.key) || !CGNAT8_RE.test(a.value)) continue;
    if (/\s/.test(text.slice(a.prefixEnd, a.start)) || (!a.array && a.words.length !== 1)) invalid();
    for (const w of a.words) {
      if (!CGNAT8_RE.test(w.value)) continue;
      const raw = text.slice(w.start, w.end);
      const q = /^(['"])/.exec(raw)?.[1] || '';
      let next;
      if (a.array && w.value === '100.0.0.0/8') {
        next = split.split(' ').map(s => q + s + q).join(' ');
      } else if (!q && raw === '100.0.0.0/8') {
        next = `"${split}"`;
      } else {
        if (!q || !raw.endsWith(q)) invalid();
        next = raw.replace(CGNAT8_GLOBAL_RE, (_, prefix) => prefix + split);
      }
      edits.push({ ...w, next });
    }
  }
  let next = '', pos = 0;
  for (const e of edits) { next += text.slice(pos, e.start) + e.next; pos = e.end; }
  next += text.slice(pos);
  const after = bypassValues(next);
  if (CGNAT8_RE.test(after) || (edits.length && !after.includes(split))) invalid();
  return next;
}
