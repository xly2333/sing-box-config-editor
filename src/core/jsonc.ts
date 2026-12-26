import {
  parse, parseTree, findNodeAtLocation, modify, applyEdits, createScanner, type SyntaxKind,
  printParseErrorCode, type Node as JsoncNode, type ParseError, type JSONPath
} from 'jsonc-parser';

export interface JsoncParseResult<T = any> {
  data: T | null;
  errors: Array<{ line: number; col: number; offset: number; message: string }>;
}

export function normalizeUtf8Lf(text: string): string {
  return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function parseJsonc<T = any>(text: string): JsoncParseResult<T> {
  const rawErrors: ParseError[] = [];
  const data = parse(text, rawErrors, { allowTrailingComma: true }) as T;
  const starts = [0];
  if (rawErrors.length) {
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\r' && text[i + 1] === '\n') i++;
      if (text[i] === '\r' || text[i] === '\n') starts.push(i + 1);
    }
  }
  const errors = rawErrors.map(({ offset, error }) => {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid;
    }
    return { line: lo + 1, col: offset - starts[lo] + 1, offset, message: printParseErrorCode(error) };
  });
  return { data: errors.length ? null : data, errors };
}

const end = (node: JsoncNode) => node.offset + node.length;
const newline = (text: string) => text.includes('\r\n') ? '\r\n' : '\n';

function lineIndentStart(text: string, at: number): number {
  let p = at;
  while (p > 0 && (text[p - 1] === ' ' || text[p - 1] === '\t')) p--;
  return p;
}

function ownLine(text: string, start: number): boolean {
  return !start || text[start - 1] === '\n' || text[start - 1] === '\r';
}

function indentAt(text: string, at: number, depth: number): string {
  const start = lineIndentStart(text, at);
  return ownLine(text, start) ? text.slice(start, at) : '  '.repeat(depth);
}

function formatted(value: unknown, indent: string, eol: string): string {
  return (JSON.stringify(value, null, 2) ?? 'null').split('\n').join(eol + indent);
}

// jsonc-parser declares an ambient const enum. Type-check the token numbers
// against its members without importing the enum under isolatedModules.
const commaToken: SyntaxKind.CommaToken = 5;
const lineComment: SyntaxKind.LineCommentTrivia = 12;
const blockComment: SyntaxKind.BlockCommentTrivia = 13;
const lineBreak: SyntaxKind.LineBreakTrivia = 14;
const eof: SyntaxKind.EOF = 17;

// Scan only the space between two AST children. A same-line // belongs to
// the left child even after its comma. A block after the comma can lead the next child.
function gap(text: string, parent: JsoncNode, idx: number) {
  const list = parent.children ?? [];
  const left = list[idx - 1], right = list[idx];
  const start = left ? end(left) : parent.offset + 1;
  const stop = right ? right.offset : end(parent) - 1;
  const scanner = createScanner(text);
  scanner.setPosition(start);
  let comma = -1, tail = start, lead = stop, sameLine = !!left;
  while (scanner.getPosition() < stop) {
    const kind = scanner.scan();
    const pos = scanner.getTokenOffset();
    if (kind === commaToken) {
      comma = pos;
      lead = stop;
    } else if (kind === lineBreak) {
      sameLine = false;
    } else if (kind === lineComment || kind === blockComment) {
      let next = scanner.getPosition();
      while (text[next] === ' ' || text[next] === '\t') next++;
      const endsLine = kind === lineComment || text[next] === '\n' || text[next] === '\r';
      if (sameLine && (comma < 0 || !right || (endsLine && lead === stop))) {
        tail = scanner.getPosition();
      } else if (right && (left || parent.type === 'object')) {
        lead = Math.min(lead, pos);
      }
    } else if (kind === eof) break;
  }
  return { comma, tail, lead };
}

function extract(text: string, parent: JsoncNode, idx: number) {
  const node = parent.children![idx];
  const before = gap(text, parent, idx);
  const after = gap(text, parent, idx + 1);
  const raw = text.slice(before.lead, end(node));
  const comma = after.comma >= 0 ? after.comma : before.comma;
  const suffix = after.comma >= 0 && after.comma < after.tail
    ? text.slice(end(node), after.comma) + text.slice(after.comma + 1, after.tail)
    : text.slice(end(node), after.tail);
  let start = before.lead, stop = after.tail;
  if (comma === stop) stop++;
  const line = lineIndentStart(text, start);
  let p = stop;
  while (text[p] === ' ' || text[p] === '\t') p++;
  if (ownLine(text, line) && (text[p] === '\r' || text[p] === '\n')) {
    start = line;
    stop = p + (text.startsWith('\r\n', p) ? 2 : 1);
  }
  let prefix = text.slice(0, start), rest = text.slice(stop);
  if (comma >= 0 && comma < start) prefix = text.slice(0, comma) + text.slice(comma + 1, start);
  if (comma >= stop) rest = text.slice(stop, comma) + text.slice(comma + 1);
  return { removed: prefix + rest, raw, suffix };
}

function insert(text: string, parent: JsoncNode, idx: number, depth: number, raw: string, suffix = '') {
  const list = parent.children ?? [];
  const eol = newline(text);
  const { comma, lead, tail } = gap(text, parent, idx);
  if (idx < list.length) {
    const line = lineIndentStart(text, lead);
    const sep = ownLine(text, line) || suffix ? eol + indentAt(text, lead, depth) : '';
    return text.slice(0, lead) + raw + ',' + suffix + sep + text.slice(lead);
  }
  const last = list.at(-1);
  const close = end(parent) - 1;
  const indent = last ? indentAt(text, last.offset, depth) : '  '.repeat(depth);
  const line = lineIndentStart(text, close);
  const prefix = last && comma < 0
    ? text.slice(0, end(last)) + ',' + text.slice(end(last), line)
    : text.slice(0, line);
  const body = raw + (comma >= 0 ? ',' : '') + suffix;
  if (ownLine(text, line)) return prefix + indent + body + eol + text.slice(line);
  if (!suffix && !raw.includes('\n') && (!last || tail === end(last))) {
    return prefix + body + text.slice(line);
  }
  return prefix + eol + indent + body + eol + indentAt(text, close, depth - 1) + text.slice(close);
}

function treeOf(text: string) {
  return parseTree(text, [], { allowTrailingComma: true });
}

/** Patch the smallest existing container, preserving all sibling source slices. */
export function patchJsonc(text: string, path: JSONPath, value: unknown): string {
  const root = treeOf(text);
  if (!root || !path.length) {
    if (value === undefined) return text;
    return applyEdits(text, modify(text, path, value, { formattingOptions: {
      tabSize: 2, insertSpaces: true, eol: newline(text)
    } }));
  }
  const target = findNodeAtLocation(root, path);
  if (target) {
    if (value === undefined) {
      const node = target.parent?.type === 'property' ? target.parent : target;
      const parent = node.parent!;
      return extract(text, parent, parent.children!.indexOf(node)).removed;
    }
    const anchor = target.parent?.type === 'property' ? target.parent : target;
    return text.slice(0, target.offset) + formatted(value, indentAt(text, anchor.offset, path.length), newline(text)) + text.slice(end(target));
  }
  if (value === undefined) return text;
  let child = value;
  for (let i = path.length - 1; i >= 0; i--) {
    const key = path[i];
    const parent = findNodeAtLocation(root, path.slice(0, i));
    if (!parent) {
      child = typeof key === 'string' ? { [key]: child } : [child];
      continue;
    }
    if (typeof key === 'string' ? parent.type !== 'object' : parent.type !== 'array') return text;
    const last = parent.children?.at(-1);
    const indent = last ? indentAt(text, last.offset, i + 1) : '  '.repeat(i + 1);
    const label = typeof key === 'string' ? JSON.stringify(key) + ': ' : '';
    return insert(text, parent, parent.children?.length ?? 0, i + 1, label + formatted(child, indent, newline(text)));
  }
  return text;
}

function arrayAt(text: string, path: JSONPath) {
  const root = treeOf(text);
  const node = root && findNodeAtLocation(root, path);
  return node?.type === 'array' ? node : undefined;
}

export function insertJsoncArrayItems(text: string, path: JSONPath, index: number, values: readonly unknown[]): string {
  if (!values.length) return text;
  const parent = arrayAt(text, path);
  if (!parent) return patchJsonc(text, path, values);
  const list = parent.children ?? [];
  const idx = Math.max(0, Math.min(index, list.length));
  const ref = list[idx] ?? list.at(-1);
  const depth = path.length + 1;
  const indent = ref ? indentAt(text, ref.offset, depth) : '  '.repeat(depth);
  const eol = newline(text);
  const raw = values.map(v => formatted(v, indent, eol)).join(',' + eol + indent);
  return insert(text, parent, idx, depth, raw);
}

export function insertJsoncArrayItem(text: string, arrayPath: JSONPath, index: number, value: unknown): string {
  return insertJsoncArrayItems(text, arrayPath, index, [value]);
}

export function removeJsoncArrayItem(text: string, arrayPath: JSONPath, index: number): string {
  const arr = arrayAt(text, arrayPath);
  return arr?.children?.[index] ? extract(text, arr, index).removed : text;
}

export function moveJsoncArrayItem(text: string, arrayPath: JSONPath, fromIdx: number, toIdx: number): string {
  const arr = arrayAt(text, arrayPath);
  if (fromIdx === toIdx || !arr?.children?.[fromIdx] || !arr.children[toIdx]) return text;
  const { removed, raw, suffix } = extract(text, arr, fromIdx);
  const next = arrayAt(removed, arrayPath);
  return next ? insert(removed, next, toIdx, arrayPath.length + 1, raw, suffix) : text;
}

export function patchJsoncMany(text: string, patches: Array<{ path: JSONPath; value: unknown }>): string {
  return patches.reduce((next, p) => patchJsonc(next, p.path, p.value), text);
}
