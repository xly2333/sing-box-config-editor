function stripUnquotedYamlComment(val: string): string {
  let inQ = '';
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (inQ) {
      if (ch === inQ && (inQ === "'" || val[i - 1] !== '\\')) inQ = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQ = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(val[i - 1]))) {
      return val.slice(0, i).trim();
    }
  }
  return val.trim();
}

function unquoteYamlScalar(raw: string): string {
  const v = stripUnquotedYamlComment(raw);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    const inner = v.slice(1, -1);
    return v[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner;
  }
  return v;
}

function splitInlineYamlMap(body: string, parentPrefix = ''): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  let depth = 0;
  let inQuote = '';
  let start = 0;

  const pushSeg = (seg: string) => {
    const idx = colon(seg);
    if (idx <= 0) return;
    const k = seg.slice(0, idx).trim().replace(/^["']|["']$/g, '');
    const rawV = stripUnquotedYamlComment(seg.slice(idx + 1).trim());
    if (!k) return;
    if (rawV.startsWith('{') && rawV.endsWith('}')) {
      const nextPrefix = parentPrefix ? `${parentPrefix}.${k}` : k;
      Object.assign(out, splitInlineYamlMap(rawV.slice(1, -1), nextPrefix));
      return;
    }
    const v = unquoteYamlScalar(rawV);
    out[parentPrefix ? `${parentPrefix}.${k}` : k] = v;
  };

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inQuote) {
      if (ch === inQuote && (inQuote === "'" || body[i - 1] !== '\\')) inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'") inQuote = ch;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      pushSeg(body.slice(start, i));
      start = i + 1;
    }
  }
  pushSeg(body.slice(start));
  return out;
}

function colon(text: string) {
  const match = /^\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^:'"]+?)\s*:/.exec(text);
  return match ? match[0].length - 1 : -1;
}

type Fields = Record<string, string>;
type Row = { name: string; fields: Fields };

// Only parse the proxy list and provider map. Keep parent indentation so
// siblings after a nested header/list return to the correct options block.
export function clashRows(yaml: string, section: 'proxies' | 'proxy-providers'): Row[] {
  const rows: Row[] = [];
  const parents: Array<{ indent: number; path: string }> = [];
  let sectionIndent = -1, itemIndent = -1;
  let row: Row | undefined;
  const list = section === 'proxies';
  for (const line of yaml.split(/\r?\n/)) {
    let body = stripUnquotedYamlComment(line.trim());
    if (!body) continue;
    let indent = line.length - line.trimStart().length;
    const dash = /^-(?:\s+|$)/.exec(body);
    const sep = colon(body);
    if (sectionIndent < 0) {
      if (sep > 0 && unquoteYamlScalar(body.slice(0, sep)) === section) sectionIndent = indent;
      continue;
    }
    if (indent < sectionIndent || (indent === sectionIndent && !(list && dash))) break;
    if (itemIndent < 0) itemIndent = indent;
    if (indent < itemIndent) break;
    if (indent === itemIndent) {
      if (list ? !dash : sep < 1) continue;
      parents.length = 0;
      row = { name: list ? '' : unquoteYamlScalar(body.slice(0, sep)), fields: Object.create(null) };
      rows.push(row);
      const rest = body.slice(list ? dash![0].length : sep + 1);
      indent += body.length - rest.trimStart().length;
      body = rest.trim();
      if (!body) continue;
      if (body.startsWith('{') && body.endsWith('}')) {
        Object.assign(row.fields, splitInlineYamlMap(body.slice(1, -1)));
        continue;
      }
    } else if (dash && row) {
      while (parents.length && parents[parents.length - 1].indent > indent) parents.pop();
      const key = parents[parents.length - 1]?.path;
      const value = unquoteYamlScalar(body.slice(dash[0].length));
      if (key && value) row.fields[key] = [row.fields[key], value].filter(Boolean).join(',');
      continue;
    }
    if (!row) continue;
    const idx = colon(body);
    if (idx <= 0) continue;
    while (parents.length && parents[parents.length - 1].indent >= indent) parents.pop();
    const k = unquoteYamlScalar(body.slice(0, idx));
    const parent = parents[parents.length - 1]?.path;
    const key = parent ? `${parent}.${k}` : k;
    const val = body.slice(idx + 1).trim();
    if (!val) parents.push({ indent, path: key });
    else if (val.startsWith('{') && val.endsWith('}')) {
      Object.assign(row.fields, splitInlineYamlMap(val.slice(1, -1), key));
    } else row.fields[key] = unquoteYamlScalar(val);
  }
  return rows;
}

export function parseClashProxyProviders(yaml: string) {
  return clashRows(yaml, 'proxy-providers').map(({ name, fields }) => {
    const n = Number(fields.interval);
    const interval = Number.isSafeInteger(n) && n > 0 ? (n % 60 ? `${n}s` : `${n / 60}m`) : undefined;
    return { tag: name, url: fields.url || '', interval };
  }).filter(p => p.tag);
}
