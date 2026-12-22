import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GO_DIR = path.join(ROOT, 'dist-go');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = `v${pkg.version}`;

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

const goBin = findGoBin();
if (!goBin) {
  if (process.env.ALLOW_SKIP_GO === '1') {
    console.warn('[build-go] Go toolchain not found; ALLOW_SKIP_GO=1 set, skipping.');
    process.exit(0);
  }
  console.error('[build-go] Error: Go toolchain not found in PATH or GO_BIN.');
  process.exit(1);
}

fs.rmSync(GO_DIR, { recursive: true, force: true });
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
