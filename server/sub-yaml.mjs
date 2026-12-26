// Clash proxies 子集。映射键按缩进栈展开，流式集合仅在最外层逗号处分隔。
const invalid = () => { throw new SyntaxError('Clash YAML 节点语法不支持或不完整'); };

function scalar(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) return JSON.parse(s);
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) invalid();
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!>|]/.test(s)) invalid();
  return s;
}

function scan(s, separator, allowOpen = false) {
  const parts = [];
  let start = 0, quote = '', depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === "'" && quote === "'" && s[i + 1] === "'") i++;
      else if (c === quote) quote = '';
    } else if ((c === '"' || c === "'") && (!i || /[\s,:{[]/.test(s[i - 1]))) quote = c;
    else if (c === '#' && (!i || /\s/.test(s[i - 1]))) { s = s.slice(0, i); break; }
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (depth === 0 && c === separator) {
      if (separator === ':') return [s.slice(0, i), s.slice(i + 1)];
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote) invalid();
  if (allowOpen) return { text: s.trim(), depth };
  if (depth || separator === ':') invalid();
  if (s.slice(start).trim()) parts.push(s.slice(start).trim());
  return parts;
}

function mapping(s, prefix, out, depth = 0) {
  if (depth > 32) invalid();
  const [key, value] = scan(s, ':');
  const name = scalar(key);
  if (!name) invalid();
  const k = prefix ? prefix + '.' + name : name;
  const v = value.trim();
  if (!v) return k;
  if (v.startsWith('{')) {
    if (!v.endsWith('}')) invalid();
    for (const pair of scan(v.slice(1, -1), ',')) mapping(pair, k, out, depth + 1);
  } else if (v.startsWith('[')) {
    if (!v.endsWith(']')) invalid();
    out[k] = scan(v.slice(1, -1), ',').map(scalar).join(',');
  } else out[k] = scalar(v);
}

function inlineItem(s) {
  if (!s.startsWith('{') || !s.endsWith('}')) invalid();
  const item = Object.create(null);
  for (const pair of scan(s.slice(1, -1), ',')) mapping(pair, '', item);
  return item;
}

export function clashItems(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const items = [], stack = [];
  let root = -1, itemIndent = -1, current;
  for (let i = 0; i < lines.length; i++) {
    let raw = lines[i];
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    let indent = raw.length - raw.trimStart().length;
    if (root < 0) {
      const head = /^\s*(?:proxies|"proxies"|'proxies')\s*:\s*/.exec(raw);
      if (!head) continue;
      root = indent;
      raw = raw.slice(head[0].length);
    } else if (indent <= root && !raw.trimStart().startsWith('-')) break;
    let { text: body, depth } = scan(raw.trim(), null, true);
    while (depth > 0 && i + 1 < lines.length) {
      const next = scan(lines[++i].trim(), null, true);
      body += ' ' + next.text;
      depth += next.depth;
    }
    if (depth) invalid();
    if (!body) continue;
    if (body.startsWith('[')) {
      if (!body.endsWith(']') || items.length) invalid();
      return scan(body.slice(1, -1), ',').map(inlineItem);
    }
    const dash = /^-(?:\s+|$)/.exec(body);
    if (dash && (itemIndent < 0 || indent === itemIndent)) {
      itemIndent = indent;
      stack.length = 0;
      indent += dash[0].length;
      body = body.slice(dash[0].length);
      if (body.startsWith('{')) {
        items.push(inlineItem(body));
        current = null;
        continue;
      }
      current = Object.create(null);
      items.push(current);
      if (!body) continue;
    } else if (dash) {
      while (stack.length && stack.at(-1).indent > indent) stack.pop();
      const key = stack.at(-1)?.key;
      if (!current || !key) invalid();
      current[key] = (current[key] ? current[key] + ',' : '') + scalar(body.slice(dash[0].length));
      continue;
    }
    if (!current || indent <= itemIndent) invalid();
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const key = mapping(body, stack.at(-1)?.key, current);
    if (key) stack.push({ key, indent });
  }
  return items;
}
