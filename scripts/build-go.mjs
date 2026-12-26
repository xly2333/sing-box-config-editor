import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GO_DIR = path.join(ROOT, 'dist-go');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = `v${pkg.version}`;
const DIST_INDEX = path.join(ROOT, 'dist', 'index.html');

function findGoBin() {
  const candidates = [
    process.env.GO_BIN,
    'go',
    'D:\\AI\\runtimes\\go\\bin\\go.exe'
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      execFileSync(c, ['version'], { stdio: 'ignore' });
      return c;
    } catch {
      // try next
    }
  }
  return null;
}

export function fileHash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Include embedded assets. Timestamps alone cannot detect a replaced binary
// or a source edit made after the manifest was written.
export function goInputHash() {
  const files = ['embed_dist.go', 'go.mod', 'package.json', 'server/recover-nrpt.ps1'];
  if (fs.existsSync(path.join(ROOT, 'go.sum'))) files.push('go.sum');
  function visit(dir) {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = dir + '/' + e.name;
      if (e.isDirectory()) visit(rel);
      else if (dir.startsWith('dist') || (rel.endsWith('.go') && !rel.endsWith('_test.go'))) files.push(rel);
    }
  }
  visit('cmd/sb-edit');
  visit('dist');
  const hash = crypto.createHash('sha256');
  for (const rel of files.sort()) hash.update(rel + '\0' + fileHash(path.join(ROOT, rel)) + '\n');
  return hash.digest('hex');
}

function build() {
  // Invalidate any previous run even when ALLOW_SKIP_GO permits a missing toolchain.
  fs.rmSync(GO_DIR, { recursive: true, force: true });
  const goBin = findGoBin();
  if (!goBin) {
    if (process.env.ALLOW_SKIP_GO === '1') {
      console.warn('[build-go] Go toolchain not found; ALLOW_SKIP_GO=1 set, skipping.');
      process.exit(0);
    }
    console.error('[build-go] Error: Go toolchain not found in PATH or GO_BIN.');
    process.exit(1);
  }

  if (!fs.existsSync(DIST_INDEX)) {
    console.error('[build-go] Error: dist/index.html not found. Run npm run build first so Go can embed the WebUI.');
    process.exit(1);
  }

  const inputs = goInputHash();
  fs.mkdirSync(GO_DIR, { recursive: true });

  const targets = [
    {
      label: 'linux/arm64 (Android Root sb-edit)',
      env: { CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'arm64' },
      ldflags: `-s -w -X main.appVersion=${VERSION}`,
      out: path.join(GO_DIR, 'sb-edit-android-arm64')
    },
    {
      label: 'windows/amd64 (Windows Desktop GUI)',
      env: { CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64' },
      ldflags: `-s -w -H=windowsgui -X main.appVersion=${VERSION}`,
      out: path.join(GO_DIR, 'sing-box-edit.exe')
    }
  ];

  for (const t of targets) {
    execFileSync(
      goBin,
      ['build', '-trimpath', `-ldflags=${t.ldflags}`, '-o', t.out, './cmd/sb-edit'],
      { cwd: ROOT, env: { ...process.env, ...t.env }, stdio: 'inherit' }
    );
    const kb = (fs.statSync(t.out).size / 1024).toFixed(1);
    console.log(`[build-go] Built ${path.basename(t.out)} (${kb} KB) — ${t.label}`);
  }
  if (goInputHash() !== inputs) throw new Error('Go build inputs changed during build');
  const hashes = Object.fromEntries(targets.map(t => [path.basename(t.out), fileHash(t.out)]));
  fs.writeFileSync(path.join(GO_DIR, 'build-manifest.json'), JSON.stringify({ version: VERSION, inputs, hashes }) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
