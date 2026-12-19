import {
  parse,
  parseTree,
  findNodeAtLocation,
  modify,
  applyEdits,
  printParseErrorCode,
  type ParseError,
  type JSONPath,
  type ModificationOptions
} from 'jsonc-parser';

const DEFAULT_FORMAT: ModificationOptions['formattingOptions'] = {
  tabSize: 2,
  insertSpaces: true,
  eol: '\n'
};

export interface JsoncParseResult<T = any> {
  data: T | null;
  errors: Array<{ line: number; col: number; offset: number; message: string }>;
}

function offsetToLineCol(text: string, offset: number): { line: number; col: number } {
  let line = 1;
  let col = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}

export function parseJsonc<T = any>(text: string): JsoncParseResult<T> {
  const rawErrors: ParseError[] = [];
  const data = parse(text, rawErrors, { allowTrailingComma: true, disallowComments: false }) as T;
  const errors = rawErrors.map((e) => {
    const pos = offsetToLineCol(text, e.offset);
    return {
      line: pos.line,
      col: pos.col,
      offset: e.offset,
      message: printParseErrorCode(e.error)
    };
  });
  return { data: errors.length ? null : data, errors };
}

/**
 * Losslessly patch a single JSON path while preserving comments & formatting.
 * Pass `value === undefined` to delete a property or array element.
 */
export function patchJsonc(text: string, path: JSONPath, value: unknown): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const edits = modify(text, path, value, {
    formattingOptions: { ...DEFAULT_FORMAT, eol }
  });
  return applyEdits(text, edits);
}

function detectIndentAt(text: string, offset: number, fallbackDepth: number): string {
  let i = offset - 1;
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t')) i--;
  if (i < 0 || text[i] === '\n' || text[i] === '\r') {
    return text.slice(i + 1, offset);
  }
  return '  '.repeat(fallbackDepth);
}

function formatJsonValue(value: unknown, indent: string, eol: string): string {
  const raw = JSON.stringify(value, null, 2);
  const lines = raw.split('\n');
  if (lines.length <= 1) return raw;
  return lines.map((ln, idx) => (idx === 0 ? ln : indent + ln)).join(eol);
}

/**
 * Losslessly insert an item into a JSONC array at `index` using exact AST node
 * boundaries so trailing `//` comments on sibling elements are 100% preserved.
 */
export function insertJsoncArrayItem(text: string, arrayPath: JSONPath, index: number, value: unknown): string {
  const tree = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  const arrNode = tree ? findNodeAtLocation(tree, arrayPath) : undefined;
  if (!arrNode || arrNode.type !== 'array') {
    return patchJsonc(text, arrayPath, [value]);
  }
  const children = arrNode.children || [];
  if (children.length === 0) {
    return patchJsonc(text, arrayPath, [value]);
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const pos = Math.max(0, Math.min(index, children.length));

  if (pos < children.length) {
    const target = children[pos];
    const indent = detectIndentAt(text, target.offset, arrayPath.length + 1);
    const formatted = formatJsonValue(value, indent, eol);
    return text.slice(0, target.offset) + `${formatted},${eol}${indent}` + text.slice(target.offset);
  }

  // Append after last element while keeping any trailing `//` comment on the last element's line
  const last = children[children.length - 1];
  const indent = detectIndentAt(text, last.offset, arrayPath.length + 1);
  const formatted = formatJsonValue(value, indent, eol);
  const lastEnd = last.offset + last.length;
  const arrClose = arrNode.offset + arrNode.length - 1;
  const tail = text.slice(lastEnd, arrClose);
  const hasComma = /^\s*,/.test(tail);
  const withComma = hasComma ? text : text.slice(0, lastEnd) + ',' + text.slice(lastEnd);
  const adjClose = arrClose + (hasComma ? 0 : 1);
  let insertPos = adjClose;
  while (insertPos > lastEnd && (withComma[insertPos - 1] === ' ' || withComma[insertPos - 1] === '\t')) {
    insertPos--;
  }
  const needsNewline = insertPos > 0 && withComma[insertPos - 1] !== '\n' && withComma[insertPos - 1] !== '\r';
  const prefix = needsNewline ? eol : '';
  const closingIndent = detectIndentAt(withComma, adjClose, arrayPath.length);
  return withComma.slice(0, insertPos) + `${prefix}${indent}${formatted}${eol}${closingIndent}` + withComma.slice(adjClose);
}

/**
 * Losslessly move an array element from `fromIdx` to `toIdx`, preserving sibling
 * comments and carrying the moved element's raw source text cleanly.
 */
export function moveJsoncArrayItem(text: string, arrayPath: JSONPath, fromIdx: number, toIdx: number): string {
  if (fromIdx === toIdx) return text;
  const { data } = parseJsonc<any>(text);
  let cur: any = data;
  for (const seg of arrayPath) cur = cur?.[seg];
  if (!Array.isArray(cur) || fromIdx < 0 || toIdx < 0 || fromIdx >= cur.length || toIdx >= cur.length) {
    return text;
  }
  const item = cur[fromIdx];
  // Remove element without eating sibling line comments
  const tree = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  const arrNode = tree ? findNodeAtLocation(tree, arrayPath) : undefined;
  const children = arrNode?.children || [];
  if (children.length !== cur.length) {
    const removed = patchJsonc(text, [...arrayPath, fromIdx], undefined);
    return insertJsoncArrayItem(removed, arrayPath, toIdx, item);
  }
  const node = children[fromIdx];
  let start = node.offset;
  while (start > 0 && (text[start - 1] === ' ' || text[start - 1] === '\t')) start--;
  let end = node.offset + node.length;
  // Consume trailing comma if present
  let p = end;
  while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
  const hadTrailingComma = text[p] === ',';
  if (hadTrailingComma) end = p + 1;
  // Consume trailing same-line whitespace & newline if no comment follows on the same line
  let q = end;
  while (q < text.length && (text[q] === ' ' || text[q] === '\t')) q++;
  if (text[q] === '\r' && text[q + 1] === '\n') end = q + 2;
  else if (text[q] === '\n') end = q + 1;

  let removed = text.slice(0, start) + text.slice(end);
  if (!hadTrailingComma && fromIdx === children.length - 1 && fromIdx > 0) {
    // Removed the last element which had no trailing comma; strip trailing comma on new last element
    const prevEnd = children[fromIdx - 1].offset + children[fromIdx - 1].length;
    if (removed[prevEnd] === ',') {
      removed = removed.slice(0, prevEnd) + removed.slice(prevEnd + 1);
    }
  }
  return insertJsoncArrayItem(removed, arrayPath, toIdx, item);
}

/**
 * Apply multiple sequential lossless patches onto JSONC text.
 */
export function patchJsoncMany(text: string, patches: Array<{ path: JSONPath; value: unknown }>): string {
  let next = text;
  for (const p of patches) {
    next = patchJsonc(next, p.path, p.value);
  }
  return next;
}
