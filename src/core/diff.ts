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

  // Trim identical prefix & suffix for fast LCS on large configs
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  // Guard huge edits to stay snappy on mobile WebView
  const raw: DiffLine[] = [];
  for (let i = 0; i < start; i++) {
    raw.push({ kind: 'same', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  if (midA.length * midB.length > 250000) {
    midA.forEach((t, i) => raw.push({ kind: 'del', oldLine: start + i + 1, text: t }));
    midB.forEach((t, i) => raw.push({ kind: 'add', newLine: start + i + 1, text: t }));
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        raw.push({ kind: 'same', oldLine: start + i + 1, newLine: start + j + 1, text: midA[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        raw.push({ kind: 'del', oldLine: start + i + 1, text: midA[i] });
        i++;
      } else {
        raw.push({ kind: 'add', newLine: start + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) { raw.push({ kind: 'del', oldLine: start + i + 1, text: midA[i] }); i++; }
    while (j < n) { raw.push({ kind: 'add', newLine: start + j + 1, text: midB[j] }); j++; }
  }

  for (let i = endA + 1, j = endB + 1; i < a.length; i++, j++) {
    raw.push({ kind: 'same', oldLine: i + 1, newLine: j + 1, text: a[i] });
  }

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
  return result;
}
