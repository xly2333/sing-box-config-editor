import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DIST_DIR = path.join(PROJECT_ROOT, 'dist');

function readAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    if (pkg?.version) return `v${pkg.version}`;
  } catch { /* fallback */ }
  return 'v1.7.1';
}

export const APP_VERSION = readAppVersion();

export function isWindows() {
  return process.platform === 'win32';
}

export function normalizeLF(text) {
  return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function resolveSafePath(workDir, rel) {
  if (!rel || typeof rel !== 'string' || !rel.trim()) {
    const err = new Error('Invalid relative path');
    err.statusCode = 400;
    throw err;
  }
  const cleaned = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const rootNorm = path.resolve(workDir);
  const full = path.resolve(rootNorm, cleaned);
  const prefix = rootNorm.endsWith(path.sep) ? rootNorm : rootNorm + path.sep;
  if (full !== rootNorm && !full.startsWith(prefix)) {
    const err = new Error('Path escapes working directory');
    err.statusCode = 400;
    throw err;
  }
  return full;
}

export function resolveSafeFilePath(workDir, rel) {
  const full = resolveSafePath(workDir, rel);
  const rootNorm = path.resolve(workDir);
  if (full === rootNorm) {
    const err = new Error('Path points to working directory itself');
    err.statusCode = 400;
    throw err;
  }
  return full;
}

export function isCandidateConfigName(name) {
  if (!name || name.startsWith('.')) return false;
  const low = name.toLowerCase();
  if (low.endsWith('.tmp.json') || low.endsWith('.bak') || low.includes('.bak-')) return false;
  if (['package.json', 'package-lock.json', 'tsconfig.json'].includes(low)) return false;
  return low.endsWith('.json') || low.endsWith('.jsonc') || low.startsWith('config.json');
}

export function listWorkspaceConfigFiles(workDir) {
  const seen = new Set();
  const out = [];
  const add = (rel) => { if (!seen.has(rel)) { seen.add(rel); out.push(rel); } };
  try {
    for (const d of fs.readdirSync(workDir, { withFileTypes: true })) {
      if (!d.isDirectory() && isCandidateConfigName(d.name)) add(d.name);
    }
  } catch { /* ignore */ }
  for (const sub of ['configs', 'confdir']) {
    const sp = path.join(workDir, sub);
    try {
      if (fs.existsSync(sp) && fs.statSync(sp).isDirectory()) {
        for (const d of fs.readdirSync(sp, { withFileTypes: true })) {
          if (!d.isDirectory() && isCandidateConfigName(d.name)) add(`${sub}/${d.name}`);
        }
      }
    } catch { /* ignore */ }
  }
  out.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
  return out.length ? out : ['config.json'];
}

export function atomicWrite(targetPath, content) {
  const clean = normalizeLF(content);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  let mode = 0o644, uid = null, gid = null;
  try {
    if (fs.existsSync(targetPath)) {
      const st = fs.statSync(targetPath);
      mode = st.mode & 0o777;
      uid = st.uid;
      gid = st.gid;
    }
  } catch { /* ignore */ }
  const rand = crypto.randomBytes(6).toString('hex');
  const tmp = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.write.${process.pid}.${rand}.tmp`);
  try {
    fs.writeFileSync(tmp, clean, { encoding: 'utf8', mode });
    if (!isWindows()) {
      try { fs.chmodSync(tmp, mode); } catch { /* ignore */ }
      if (uid !== null && gid !== null) {
        try { fs.chownSync(tmp, uid, gid); } catch { /* ignore */ }
      }
    }
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function uniqueBackupStamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function backupDir(workDir) {
  return path.join(workDir, '.editor-backups');
}

export function profilesDir(workDir) {
  return path.join(workDir, '.editor-profiles');
}

export function cleanProfileName(s) {
  return String(s || '').trim().replace(/[/\\]/g, '_').replace(/\.\./g, '').replace(/\.json$/i, '').trim();
}

export function pruneBackups(dir, keep = 30) {
  try {
    const files = [];
    for (const name of fs.readdirSync(dir)) {
      try {
        const st = fs.statSync(path.join(dir, name));
        if (!st.isDirectory()) files.push({ name, mtime: st.mtimeMs });
      } catch { /* ignore concurrent delete */ }
    }
    if (files.length <= keep) return;
    files.sort((a, b) => b.mtime - a.mtime);
    for (const old of files.slice(keep)) {
      try { fs.unlinkSync(path.join(dir, old.name)); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

export function readTailLines(filePath, tailCount = 150) {
  const count = Math.max(1, Math.min(1000, Number.isFinite(tailCount) ? Math.trunc(tailCount) : 150));
  if (!fs.existsSync(filePath)) return '';
  const stat = fs.statSync(filePath);
  if (stat.isDirectory() || stat.size === 0) return '';
  const maxRead = Math.min(stat.size, 256 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxRead);
    fs.readSync(fd, buf, 0, maxRead, stat.size - maxRead);
    const lines = buf.toString('utf8').split(/\r?\n/);
    return lines.slice(-count).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

export function stripJsoncComments(src) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      if (i < src.length) out += '\n';
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i + 1 < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

export function detectLocalInboundProxy(workDir) {
  try {
    const raw = fs.readFileSync(path.join(workDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '');
    const cfg = JSON.parse(stripJsoncComments(raw));
    const inbs = Array.isArray(cfg?.inbounds) ? cfg.inbounds : [];
    for (const want of ['mixed', 'http', 'socks']) {
      for (const inb of inbs) {
        if (String(inb?.type || '').toLowerCase() === want && Number(inb?.listen_port) > 0) {
          return want === 'socks'
            ? `socks5://127.0.0.1:${inb.listen_port}`
            : `http://127.0.0.1:${inb.listen_port}`;
        }
      }
    }
  } catch { /* ignore */ }
  return '';
}
