export function editorKeyAction(key: string, released: boolean) {
  if (key === 'Escape') return 'release';
  if (key !== 'Tab') return 'ignore';
  return released ? 'leave' : 'indent';
}

// Textarea selections use LF offsets, even for files read with CRLF.
export function indentSelection(text: string, start: number, end: number, reverse: boolean) {
  if (!reverse && !text.slice(start, end).includes('\n')) {
    return { text: text.slice(0, start) + '  ' + text.slice(end), start: start + 2, end: start + 2 };
  }
  const first = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  // A range ending at column zero does not include the next line.
  const limit = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const newline = text.indexOf('\n', limit);
  const last = newline < 0 ? text.length : newline;
  let nextStart = start, nextEnd = end, offset = first;
  const lines = text.slice(first, last).split('\n').map(line => {
    const remove = reverse ? line.match(/^(?:\t| {1,2})/)?.[0].length ?? 0 : 0;
    const delta = (pos: number) => reverse ? -Math.min(remove, pos - offset) : 2;
    if (offset <= start) nextStart += delta(start);
    nextEnd += delta(end);
    offset += line.length + 1;
    return reverse ? line.slice(remove) : '  ' + line;
  });
  return { text: text.slice(0, first) + lines.join('\n') + text.slice(last), start: nextStart, end: nextEnd };
}

export function parseLine(input: string) {
  const n = Number(input);
  return /^\d+$/.test(input) && Number.isSafeInteger(n) && n > 0 ? n : null;
}
