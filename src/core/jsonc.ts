import {
  parse,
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
