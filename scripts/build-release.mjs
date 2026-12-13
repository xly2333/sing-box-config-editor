import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = `v${pkg.version}`;
const DIST = path.join(ROOT, 'dist');
const KSU_ZIP = path.join(ROOT, 'dist-ksu', 'sing-box-edit-ksu.zip');
const RELEASE_DIR = path.join(ROOT, 'dist-release');
const PORTABLE_STAGE = path.join(RELEASE_DIR, '_portable_staging');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('Error: dist/index.html not found. Run vite build first.');
  process.exit(1);
}
if (!fs.existsSync(KSU_ZIP)) {
  console.error('Error: dist-ksu/sing-box-edit-ksu.zip not found. Run build-ksu.mjs first.');
  process.exit(1);
}

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function walkFiles(dir, base = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, rel));
    else out.push({ rel, full });
  }
  return out;
}

function buildZip(files, outZipPath) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { rel, full } of files) {
    const data = fs.readFileSync(full);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(rel, 'utf8');
    const crc = crc32(data);
    const method = 8;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    const unixMode = (rel.endsWith('.sh') || path.basename(rel) === 'sb-edit') ? 0o100755 : 0o100644;
    central.writeUInt32LE((unixMode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);

  fs.writeFileSync(outZipPath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
fs.mkdirSync(RELEASE_DIR, { recursive: true });

const ksuOut = path.join(RELEASE_DIR, `sing-box-edit-ksu-${VERSION}.zip`);
fs.copyFileSync(KSU_ZIP, ksuOut);

fs.mkdirSync(path.join(PORTABLE_STAGE, 'server'), { recursive: true });
copyDir(DIST, path.join(PORTABLE_STAGE, 'dist'));
fs.copyFileSync(path.join(ROOT, 'server', 'server.mjs'), path.join(PORTABLE_STAGE, 'server', 'server.mjs'));
fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(PORTABLE_STAGE, 'README.md'));
fs.copyFileSync(path.join(ROOT, 'scripts', 'start-windows.vbs'), path.join(PORTABLE_STAGE, 'start-windows.vbs'));

const startBat = [
  '@echo off',
  'chcp 65001 >nul',
  'cd /d "%~dp0"',
  'set "WORKDIR=%~1"',
  'if "%WORKDIR%"=="" (',
  '  if exist "%~dp0config.json" set "WORKDIR=%~dp0"',
  '  if not exist "%~dp0config.json" if exist "%~dp0..\\config.json" set "WORKDIR=%~dp0.."',
  ')',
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
  'WORKDIR="${1:-$DIR}"',
  'if [ ! -f "$WORKDIR/config.json" ] && [ -f "$(dirname "$DIR")/config.json" ]; then',
  '  WORKDIR="$(dirname "$DIR")"',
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
const GO_DIR = path.join(ROOT, 'dist-go');
const androidBin = path.join(GO_DIR, 'sb-edit-android-arm64');
if (fs.existsSync(androidBin)) {
  const stage = path.join(RELEASE_DIR, '_android_stage');
  fs.mkdirSync(stage, { recursive: true });
  fs.copyFileSync(androidBin, path.join(stage, 'sb-edit'));
  fs.copyFileSync(path.join(ROOT, 'box4-bundle', 'ctl.sh'), path.join(stage, 'ctl.sh'));
  fs.copyFileSync(path.join(ROOT, 'box4-bundle', 'install.sh'), path.join(stage, 'install.sh'));
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(stage, 'README.md'));
  const androidZip = path.join(RELEASE_DIR, `sb-edit-android-arm64-${VERSION}.zip`);
  buildZip(walkFiles(stage), androidZip);
  fs.rmSync(stage, { recursive: true, force: true });
  archives.push(androidZip);
}
const winBin = path.join(GO_DIR, 'sing-box-edit.exe');
if (fs.existsSync(winBin)) {
  const winOut = path.join(RELEASE_DIR, `sing-box-edit-windows-amd64-${VERSION}.exe`);
  fs.copyFileSync(winBin, winOut);
  archives.push(winOut);
}
archives.push(ksuOut, portableOut, staticOut);
const sums = archives.map((filePath) => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return `${hash}  ${path.basename(filePath)}`;
});
fs.writeFileSync(path.join(RELEASE_DIR, 'SHA256SUMS.txt'), sums.join('\n') + '\n', 'utf8');

for (const f of archives) {
  const kb = (fs.statSync(f).size / 1024).toFixed(1);
  console.log(`[package] ${path.basename(f)} (${kb} KB)`);
}
console.log('[package] SHA256SUMS.txt generated.');
