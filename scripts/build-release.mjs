import fs from 'node:fs';
import path from 'node:path';
import { fileHash, goInputHash } from './build-go.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildZip, copyDir, walkFiles } from './zip-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = `v${pkg.version}`;
const DIST = path.join(ROOT, 'dist');
const KSU_ZIP = path.join(ROOT, 'dist-ksu', 'sing-box-edit-ksu.zip');
const RELEASE_DIR = path.join(ROOT, 'dist-release');
const PORTABLE_STAGE = path.join(RELEASE_DIR, '_portable_staging');
const GO_DIR = path.join(ROOT, 'dist-go');
const androidBin = path.join(GO_DIR, 'sb-edit-android-arm64');
const winBin = path.join(GO_DIR, 'sing-box-edit.exe');

function assertGoArtifacts() {
  const targets = [androidBin, winBin];
  const manifestPath = path.join(GO_DIR, 'build-manifest.json');
  if (process.env.ALLOW_SKIP_GO === '1' && !targets.some(f => fs.existsSync(f)) && !fs.existsSync(manifestPath)) {
    console.warn('[package] Go artifacts explicitly skipped');
    return false;
  }
  if (!fs.existsSync(manifestPath)) throw new Error('Missing Go manifest. Run npm run build:go.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.version !== VERSION || manifest.inputs !== goInputHash()) {
    throw new Error('Stale Go version or inputs. Run npm run build:go.');
  }
  for (const file of targets) {
    const target = path.basename(file);
    if (!fs.existsSync(file) || manifest.hashes?.[target] !== fileHash(file)) {
      throw new Error('Missing or stale Go artifact: ' + target);
    }
    const nativeTarget = target === 'sing-box-edit.exe'
      ? process.platform === 'win32'
      : process.platform === 'linux' && process.arch === 'arm64';
    if (nativeTarget) {
      const version = execFileSync(file, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
      if (version !== 'sb-edit ' + VERSION) throw new Error(target + ' failed version check');
    }
  }
  return true;
}

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('Error: dist/index.html not found. Run vite build first.');
  process.exit(1);
}
if (!fs.existsSync(KSU_ZIP)) {
  console.error('Error: dist-ksu/sing-box-edit-ksu.zip not found. Run build-ksu.mjs first.');
  process.exit(1);
}

const hasGo = assertGoArtifacts();
fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
fs.mkdirSync(RELEASE_DIR, { recursive: true });

const ksuOut = path.join(RELEASE_DIR, `sing-box-edit-ksu-${VERSION}.zip`);
fs.copyFileSync(KSU_ZIP, ksuOut);

copyDir(DIST, path.join(PORTABLE_STAGE, 'dist'));
copyDir(path.join(ROOT, 'server'), path.join(PORTABLE_STAGE, 'server'));
fs.rmSync(path.join(PORTABLE_STAGE, 'server', 'test'), { recursive: true, force: true });
fs.writeFileSync(
  path.join(PORTABLE_STAGE, 'package.json'),
  JSON.stringify({ name: pkg.name, version: pkg.version, type: 'module', private: true }, null, 2) + '\n',
  'utf8'
);
fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(PORTABLE_STAGE, 'README.md'));
fs.copyFileSync(path.join(ROOT, 'scripts', 'start-windows.vbs'), path.join(PORTABLE_STAGE, 'start-windows.vbs'));

const startBat = [
  '@echo off',
  'chcp 65001 >nul',
  'cd /d "%~dp0"',
  'set "WORKDIR=%~1"',
  'if "%WORKDIR%"=="" (',
  '  if exist "%~dp0config.json" set "WORKDIR=%~dp0."',
  '  if not exist "%~dp0config.json" if exist "%~dp0..\\config.json" set "WORKDIR=%~dp0.."',
  ')',
  'if not "%WORKDIR%"=="" if "%WORKDIR:~-1%"=="\\" set "WORKDIR=%WORKDIR%."',
  'echo Starting sing-box config editor at http://127.0.0.1:9099 ...',
  'if "%WORKDIR%"=="" (',
  '  node server\\server.mjs --port 9099',
  ') else (',
  '  node server\\server.mjs --dir "%WORKDIR%" --port 9099',
  ')',
  'pause'
].join('\r\n') + '\r\n';
fs.writeFileSync(path.join(PORTABLE_STAGE, 'start-windows.bat'), startBat, 'utf8');

const startSh = [
  '#!/usr/bin/env sh',
  'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
  'if [ -n "$1" ]; then',
  '  WORKDIR="$1"',
  'else',
  '  WORKDIR="$DIR"',
  '  if [ ! -f "$WORKDIR/config.json" ] && [ -f "$(dirname "$DIR")/config.json" ]; then',
  '    WORKDIR="$(dirname "$DIR")"',
  '  fi',
  'fi',
  'exec node "$DIR/server/server.mjs" --dir "$WORKDIR" --port "${PORT:-9099}" --host "${HOST:-127.0.0.1}"'
].join('\n') + '\n';
fs.writeFileSync(path.join(PORTABLE_STAGE, 'start-linux.sh'), startSh, 'utf8');

const portableOut = path.join(RELEASE_DIR, `sing-box-edit-portable-${VERSION}.zip`);
buildZip(walkFiles(PORTABLE_STAGE), portableOut);
fs.rmSync(PORTABLE_STAGE, { recursive: true, force: true });

const staticOut = path.join(RELEASE_DIR, `sing-box-edit-web-static-${VERSION}.zip`);
buildZip(walkFiles(DIST), staticOut);

const archives = [];
if (hasGo) {
  const stage = path.join(RELEASE_DIR, '_android_stage');
  fs.mkdirSync(stage, { recursive: true });
  fs.copyFileSync(androidBin, path.join(stage, 'sb-edit'));
  for (const shName of ['ctl.sh', 'install.sh']) {
    const lf = fs.readFileSync(path.join(ROOT, 'box4-bundle', shName), 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(stage, shName), lf, 'utf8');
  }
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(stage, 'README.md'));
  const androidZip = path.join(RELEASE_DIR, `sb-edit-android-arm64-${VERSION}.zip`);
  buildZip(walkFiles(stage), androidZip);
  fs.rmSync(stage, { recursive: true, force: true });
  archives.push(androidZip);
}
if (hasGo) {
  const winOut = path.join(RELEASE_DIR, `sing-box-edit-windows-amd64-${VERSION}.exe`);
  fs.copyFileSync(winBin, winOut);
  archives.push(winOut);
}
archives.push(ksuOut, portableOut, staticOut);
const sums = archives.map((filePath) => {
  const hash = fileHash(filePath);
  return `${hash}  ${path.basename(filePath)}`;
});
fs.writeFileSync(path.join(RELEASE_DIR, 'SHA256SUMS.txt'), sums.join('\n') + '\n', 'utf8');

for (const f of archives) {
  const kb = (fs.statSync(f).size / 1024).toFixed(1);
  console.log(`[package] ${path.basename(f)} (${kb} KB)`);
}
console.log('[package] SHA256SUMS.txt generated.');
