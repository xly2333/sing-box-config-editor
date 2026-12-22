import {
  parse,
  parseTree,
  findNodeAtLocation,
  modify,
  applyEdits,
  printParseErrorCode,
  type Node as JsoncNode,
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

export function normalizeUtf8Lf(text: string): string {
  return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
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
  const raw = JSON.stringify(value, null, 2) ?? 'null';
  const lines = raw.split('\n');
  if (lines.length <= 1) return raw;
  return lines.map((ln, idx) => (idx === 0 ? ln : indent + ln)).join(eol);
}

function insertRawIntoArray(
  text: string,
  arrayPath: JSONPath,
  index: number,
  rawValue: string,
  trailingComment = ''
): string {
  const tree = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  const arrNode = tree ? findNodeAtLocation(tree, arrayPath) : undefined;
  if (!arrNode || arrNode.type !== 'array' || !arrNode.children || arrNode.children.length === 0) {
    return text;
  }
  const children = arrNode.children;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const pos = Math.max(0, Math.min(index, children.length));

  if (pos < children.length) {
    const target = children[pos];
    let tLineStart = target.offset;
    while (tLineStart > 0 && (text[tLineStart - 1] === ' ' || text[tLineStart - 1] === '\t')) tLineStart--;
    const targetOwnLine = tLineStart > arrNode.offset && (text[tLineStart - 1] === '\n' || text[tLineStart - 1] === '\r');
    if (targetOwnLine) {
      const indent = text.slice(tLineStart, target.offset);
      return text.slice(0, tLineStart) + `${indent}${rawValue},${trailingComment}${eol}` + text.slice(tLineStart);
    }
    if (trailingComment) {
      const indent = detectIndentAt(text, target.offset, arrayPath.length + 1);
      return text.slice(0, target.offset) + `${rawValue},${trailingComment}${eol}${indent}` + text.slice(target.offset);
    }
    return text.slice(0, target.offset) + `${rawValue}, ` + text.slice(target.offset);
  }

  // Append after last element while preserving any trailing `//` comment on the last element's line
  const last = children[children.length - 1];
  const indent = detectIndentAt(text, last.offset, arrayPath.length + 1);
  const lastEnd = last.offset + last.length;
  const arrClose = arrNode.offset + arrNode.length - 1;
  const tail = text.slice(lastEnd, arrClose);
  const tailNoComments = tail.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '').trim();
  const hasComma = tailNoComments.startsWith(',');
  const withComma = hasComma ? text : text.slice(0, lastEnd) + ',' + text.slice(lastEnd);
  const adjClose = arrClose + (hasComma ? 0 : 1);

  let cLineStart = adjClose;
  while (cLineStart > lastEnd && (withComma[cLineStart - 1] === ' ' || withComma[cLineStart - 1] === '\t')) {
    cLineStart--;
  }
  if (cLineStart > 0 && (withComma[cLineStart - 1] === '\n' || withComma[cLineStart - 1] === '\r')) {
    return withComma.slice(0, cLineStart) + `${indent}${rawValue}${trailingComment}${eol}` + withComma.slice(cLineStart);
  }
  const closingIndent = detectIndentAt(withComma, adjClose, arrayPath.length);
  return withComma.slice(0, cLineStart) + `${eol}${indent}${rawValue}${trailingComment}${eol}${closingIndent}` + withComma.slice(adjClose);
}

interface ExtractedArraySlice {
  removedText: string;
  rawValue: string;
  trailingComment: string;
  ownLine: boolean;
}

function extractArrayElementSlice(
  text: string,
  arrNode: JsoncNode,
  children: JsoncNode[],
  idx: number
): ExtractedArraySlice | null {
  if (idx < 0 || idx >= children.length) return null;
  const node = children[idx];
  const nodeEnd = node.offset + node.length;
  const rawValue = text.slice(node.offset, nodeEnd);

  let lineStart = node.offset;
  while (lineStart > 0 && (text[lineStart - 1] === ' ' || text[lineStart - 1] === '\t')) lineStart--;
  let ownLine = lineStart > arrNode.offset && (text[lineStart - 1] === '\n' || text[lineStart - 1] === '\r');

  let p = nodeEnd;
  while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
  const hasComma = text[p] === ',';
  const afterComma = hasComma ? p + 1 : nodeEnd;

  let q = afterComma;
  while (q < text.length && (text[q] === ' ' || text[q] === '\t')) q++;

  let trailingComment = '';
  let lineContentEnd = q;
  if (ownLine) {
    if (text[q] === '\n' || text[q] === '\r') {
      lineContentEnd = q;
    } else if (text[q] === '/' && text[q + 1] === '/') {
      let cEnd = q + 2;
      while (cEnd < text.length && text[cEnd] !== '\n' && text[cEnd] !== '\r') cEnd++;
      trailingComment = text.slice(afterComma, cEnd);
      lineContentEnd = cEnd;
    } else if (text[q] === '/' && text[q + 1] === '*') {
      const closeIdx = text.indexOf('*/', q + 2);
      if (closeIdx !== -1 && !text.slice(q + 2, closeIdx).includes('\n')) {
        let afterBlock = closeIdx + 2;
        while (afterBlock < text.length && (text[afterBlock] === ' ' || text[afterBlock] === '\t')) afterBlock++;
        if (text[afterBlock] === '\n' || text[afterBlock] === '\r') {
          trailingComment = text.slice(afterComma, afterBlock);
          lineContentEnd = afterBlock;
        } else {
          ownLine = false;
        }
      } else {
        ownLine = false;
      }
    } else {
      ownLine = false;
    }
  }

  if (!ownLine) {
    return null;
  }

  let cutEnd = lineContentEnd;
  if (text[cutEnd] === '\r' && text[cutEnd + 1] === '\n') cutEnd += 2;
  else if (text[cutEnd] === '\n' || text[cutEnd] === '\r') cutEnd += 1;

  let removed = text.slice(0, lineStart) + text.slice(cutEnd);
  if (idx === children.length - 1 && idx > 0) {
    const prev = children[idx - 1];
    let pc = prev.offset + prev.length;
    while (pc < removed.length && (removed[pc] === ' ' || removed[pc] === '\t')) pc++;
    if (removed[pc] === ',') {
      removed = removed.slice(0, pc) + removed.slice(pc + 1);
    }
  }

  return { removedText: removed, rawValue, trailingComment, ownLine: true };
}

/**
 * Losslessly insert an item into a JSONC array at `index` using exact AST node
 * boundaries so trailing `//` comments on sibling elements are preserved.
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
  const refNode = children[Math.min(Math.max(0, index), children.length - 1)];
  const indent = detectIndentAt(text, refNode.offset, arrayPath.length + 1);
  const formatted = formatJsonValue(value, indent, eol);
  return insertRawIntoArray(text, arrayPath, index, formatted, '');
}

/**
 * Losslessly remove an array element at `index`, cleanly removing its own line
 * and own same-line trailing `//` comment without shifting comments onto neighbors.
 */
export function removeJsoncArrayItem(text: string, arrayPath: JSONPath, index: number): string {
  const tree = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  const arrNode = tree ? findNodeAtLocation(tree, arrayPath) : undefined;
  if (!arrNode || arrNode.type !== 'array') return text;
  const children = arrNode.children || [];
  if (index < 0 || index >= children.length) return text;
  if (children.length === 1) {
    return patchJsonc(text, arrayPath, []);
  }
  const extracted = extractArrayElementSlice(text, arrNode, children, index);
  if (extracted) {
    return extracted.removedText;
  }
  return patchJsonc(text, [...arrayPath, index], undefined);
}

/**
 * Losslessly move an array element from `fromIdx` to `toIdx`, preserving both
 * sibling comments AND the moved element's own internal + trailing `//` comments.
 */
export function moveJsoncArrayItem(text: string, arrayPath: JSONPath, fromIdx: number, toIdx: number): string {
  if (fromIdx === toIdx) return text;
  const tree = parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
  const arrNode = tree ? findNodeAtLocation(tree, arrayPath) : undefined;
  const children = arrNode?.children || [];
  if (!arrNode || arrNode.type !== 'array' || fromIdx < 0 || toIdx < 0 || fromIdx >= children.length || toIdx >= children.length) {
    return text;
  }
  const extracted = extractArrayElementSlice(text, arrNode, children, fromIdx);
  if (extracted) {
    return insertRawIntoArray(extracted.removedText, arrayPath, toIdx, extracted.rawValue, extracted.trailingComment);
  }
  const { data } = parseJsonc<any>(text);
  let cur: any = data;
  for (const seg of arrayPath) cur = cur?.[seg];
  if (!Array.isArray(cur)) return text;
  const item = cur[fromIdx];
  const removed = patchJsonc(text, [...arrayPath, fromIdx], undefined);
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
