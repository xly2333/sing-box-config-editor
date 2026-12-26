import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildZip, copyDir, walkFiles } from './zip-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = `v${pkg.version}`;
const DIST = path.join(ROOT, 'dist');
const KSU_SRC = path.join(ROOT, 'ksu-module');
const OUT_DIR = path.join(ROOT, 'dist-ksu');
const STAGING = path.join(OUT_DIR, 'module');
const ZIP_PATH = path.join(OUT_DIR, 'sing-box-edit-ksu.zip');
const sourceProp = fs.readFileSync(path.join(KSU_SRC, 'module.prop'), 'utf8').replace(/\r\n/g, '\n');
// The module uses compact release codes (v1.7.5 -> 175).
const VERSION_CODE = pkg.version.replaceAll('.', '');
function checkProp(text) {
  const fields = text.split('\n').filter(line => /^version(Code)?=/.test(line));
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version) || fields.length !== 2 ||
      !fields.includes('version=' + VERSION) || !fields.includes('versionCode=' + VERSION_CODE)) {
    throw new Error('module.prop version mismatch: expected ' + VERSION + ' / ' + VERSION_CODE);
  }
}
checkProp(sourceProp);

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('Error: dist/index.html not found. Run vite build first.');
  process.exit(1);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(STAGING, 'webroot'), { recursive: true });

for (const file of ['module.prop', 'customize.sh']) {
  const text = file === 'module.prop' ? sourceProp :
    fs.readFileSync(path.join(KSU_SRC, file), 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(path.join(STAGING, file), text, 'utf8');
}

checkProp(fs.readFileSync(path.join(STAGING, 'module.prop'), 'utf8'));
copyDir(DIST, path.join(STAGING, 'webroot'));

const entries = walkFiles(STAGING);
buildZip(entries, ZIP_PATH);
const stat = fs.statSync(ZIP_PATH);
console.log(`[build:ksu] Built ${ZIP_PATH} (${(stat.size / 1024).toFixed(1)} KB, ${entries.length} files, ${VERSION})`);
