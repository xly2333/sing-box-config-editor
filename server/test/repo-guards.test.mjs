import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function stripCommentsAndStrings(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += '""';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function collectTsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      results.push(...collectTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test('tracked text files have no UTF-8 BOM and no CRLF', () => {
  const raw = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT });
  const files = raw.toString('utf8').split('\0').filter(Boolean);
  const skipPattern = /(^|\/)(package-lock\.json|.*\.lock)$|\.(vbs|bat|cmd|png|jpg|jpeg|webp|gif|ico|zip|exe|bin|wasm|db|srs)$/i;

  const offenders = [];
  for (const rel of files) {
    if (skipPattern.test(rel)) continue;
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) continue;
    const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const hasCr = buf.includes(0x0d);
    if (hasBom || hasCr) {
      offenders.push(`${rel} (bom=${hasBom}, cr=${hasCr})`);
    }
  }
  assert.deepEqual(offenders, [], `Found BOM/CRLF offenders:\n${offenders.join('\n')}`);
});

test('src/**/*.{ts,tsx} (excluding __tests__) does not call native confirm/prompt/alert', () => {
  const srcDir = path.join(ROOT, 'src');
  const files = collectTsFiles(srcDir);
  const hits = [];
  const globalDialog = /\b(?:window|globalThis|self)\s*\.\s*(?:confirm|prompt|alert)\s*\(/;
  const bareAlert = /(?:^|[^.\w$])(?<!function\s)alert\s*\(/;
  const bareConfirm = /(?:^|[^.\w$])(?<!function\s)confirm\s*\(/;
  const barePrompt = /(?:^|[^.\w$])(?<!function\s)prompt\s*\(/;
  const hasLocalBinding = (name, code) =>
    new RegExp(`\\b(?:const|let|var|function)\\s+${name}\\b|[{,(\\s]${name}\\s*[,}:?=)]`).test(code);

  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    const cleaned = stripCommentsAndStrings(code);
    if (
      globalDialog.test(cleaned) ||
      bareAlert.test(cleaned) ||
      (bareConfirm.test(cleaned) && !hasLocalBinding('confirm', cleaned)) ||
      (barePrompt.test(cleaned) && !hasLocalBinding('prompt', cleaned))
    ) {
      hits.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(hits, [], `Disallowed native dialog calls in: ${hits.join(', ')}`);
});

test('CGNAT8_RE and readAppVersion fallback match single sources of truth', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const expectedVersion = `v${pkg.version}`;

  const shellValues = fs.readFileSync(path.join(ROOT, 'server/shell-values.mjs'), 'utf8');
  const ksuShell = fs.readFileSync(path.join(ROOT, 'src/adapters/ksuShell.ts'), 'utf8');
  const reMatch = /CGNAT8_RE\s*=\s*(\/[^;\n]+\/[gimsuyd]*)/.exec(shellValues);
  const ksuMatch = /CGNAT8_RE\s*=\s*(\/[^;\n]+\/[gimsuyd]*)/.exec(ksuShell);
  assert.ok(reMatch && ksuMatch, 'Missing CGNAT8_RE literal in shell-values.mjs or ksuShell.ts');
  assert.equal(reMatch[1], ksuMatch[1], 'CGNAT8_RE mismatch between server/shell-values.mjs and src/adapters/ksuShell.ts');

  const fsUtils = fs.readFileSync(path.join(ROOT, 'server/fs-utils.mjs'), 'utf8');
  const fnStart = fsUtils.indexOf('readAppVersion');
  assert.ok(fnStart >= 0, 'Missing readAppVersion in server/fs-utils.mjs');
  const fnSlice = fsUtils.slice(fnStart, fnStart + 800);
  assert.ok(
    fnSlice.includes(expectedVersion),
    `Expected readAppVersion fallback in server/fs-utils.mjs to contain ${expectedVersion}`
  );
});

test('vite.config.ts does not define core-engine manual chunk', () => {
  const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
  assert.doesNotMatch(viteCfg, /core-engine/);
});
