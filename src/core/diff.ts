export interface DiffLine {
  kind: 'same' | 'add' | 'del' | 'hunk';
  oldLine?: number;
  newLine?: number;
  text: string;
}

/**
 * Compute a concise line-by-line diff with surrounding context lines.
 */
export function computeLineDiff(beforeText: string, afterText: string, context = 3): DiffLine[] {
  const a = beforeText.replace(/\r\n/g, '\n').split('\n');
  const b = afterText.replace(/\r\n/g, '\n').split('\n');

  const raw: DiffLine[] = [];
  const same = (i: number, j: number) => raw.push({ kind: 'same', oldLine: i + 1, newLine: j + 1, text: a[i] });
  const del = (i: number) => raw.push({ kind: 'del', oldLine: i + 1, text: a[i] });
  const add = (j: number) => raw.push({ kind: 'add', newLine: j + 1, text: b[j] });
  let budget = 250000;

  function compare(i: number, endA: number, j: number, endB: number, depth: number) {
    while (i < endA && j < endB && a[i] === b[j]) same(i++, j++);
    const limit = endA;
    while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const m = endA - i, n = endB - j;
    if (m && n && m * n <= budget) {
      // All partitions share one LCS budget. A flat table avoids allocating
      // hundreds of thousands of tiny rows for an extremely narrow edit.
      budget -= m * n;
      const width = n + 1;
      const dp = new Uint32Array((m + 1) * width);
      for (let x = m - 1; x >= 0; x--) {
        for (let y = n - 1; y >= 0; y--) {
          const k = x * width + y;
          dp[k] = a[i + x] === b[j + y] ? dp[k + width + 1] + 1 : Math.max(dp[k + width], dp[k + 1]);
        }
      }
      let k = 0;
      while (i < endA && j < endB) {
        if (a[i] === b[j]) { same(i++, j++); k += width + 1; }
        else if (dp[k + width] >= dp[k + 1]) { del(i++); k += width; }
        else { add(j++); k++; }
      }
    } else if (m && n && depth < 16) {
      // Anchor near both midpoints, including runs of repeated JSON lines.
      const center = j + (n >>> 1);
      const positions = new Map<string, number>();
      for (let y = j; y < endB; y++) {
        const prev = positions.get(b[y]);
        if (prev === undefined || Math.abs(y - center) < Math.abs(prev - center)) positions.set(b[y], y);
      }
      let xBest = -1, yBest = -1, score = Infinity;
      for (let x = i; x < endA; x++) {
        const y = positions.get(a[x]);
        if (y === undefined) continue;
        const distance = Math.abs((x - i) / m - 0.5) + Math.abs((y - j) / n - 0.5);
        if (distance < score) { xBest = x; yBest = y; score = distance; }
      }
      if (xBest >= 0) {
        compare(i, xBest, j, yBest, depth + 1);
        same(xBest, yBest);
        compare(xBest + 1, endA, yBest + 1, endB, depth + 1);
        i = endA;
        j = endB;
      }
    }
    while (i < endA) del(i++);
    while (j < endB) add(j++);
    while (i < limit) same(i++, j++);
  }
  compare(0, a.length, 0, b.length, 0);

  // Keep only changed lines plus context
  const keep = new Array(raw.length).fill(false);
  for (let idx = 0; idx < raw.length; idx++) {
    if (raw[idx].kind !== 'same') {
      for (let k = Math.max(0, idx - context); k <= Math.min(raw.length - 1, idx + context); k++) {
        keep[k] = true;
      }
    }
  }
  const result: DiffLine[] = [];
  let skipping = false;
  for (let idx = 0; idx < raw.length; idx++) {
    if (keep[idx]) {
      if (skipping && result.length > 0) {
        const line = raw[idx];
        result.push({
          kind: 'hunk',
          text: `@@ -${line.oldLine ?? '?'} +${line.newLine ?? '?'} @@`
        });
      }
      skipping = false;
      result.push(raw[idx]);
    } else {
      skipping = true;
    }
  }
  // CodeTab renders every returned row. Make any omission explicit.
  const half = 500;
  if (result.length <= half * 2) return result;
  const hidden = result.length - half * 2;
  return [...result.slice(0, half), {
    kind: 'hunk', text: '中间省略 ' + hidden + ' 行差异或上下文，请在源码中核对完整内容'
  }, ...result.slice(-half)];
}
