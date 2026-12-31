import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DIST_DIR = path.join(PROJECT_ROOT, 'dist');

function readAppVersion() {
  try {
    const pkg = JSON.parse(readText(path.join(PROJECT_ROOT, 'package.json')));
    if (pkg?.version) return `v${pkg.version}`;
  } catch { /* fallback */ }
  return 'v1.8.1';
}

export const MAX_BYTES = 16 * 1024 * 1024;
export const APP_VERSION = readAppVersion();

export function httpError(statusCode, message, responseCode) {
  return Object.assign(new Error(message), { statusCode, responseCode });
}

export function pathKey(file) {
  const key = path.resolve(file);
  return isWindows() ? key.toLowerCase() : key;
}

export function readBytes(file, limit = MAX_BYTES) {
  if (!fs.statSync(file).isFile()) throw httpError(400, '目标不是普通文件');
  const fd = fs.openSync(file, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw httpError(400, '目标不是普通文件');
    if (st.size > limit) throw httpError(413, '文件体积超限');
    const buf = Buffer.allocUnsafe(st.size + 1);
    let pos = 0;
    while (pos < buf.length) {
      const n = fs.readSync(fd, buf, pos, buf.length - pos, null);
      if (!n) break;
      pos += n;
    }
    if (pos > limit) throw httpError(413, '文件体积超限');
    if (pos !== st.size) throw httpError(409, '文件在读取期间发生变化');
    return buf.subarray(0, pos);
  } finally { fs.closeSync(fd); }
}

export function decodeText(bytes) {
  try {
    // Keep a real BOM in the returned text. Only the write path normalizes it.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { throw httpError(422, '文件不是有效的 UTF-8 文本'); }
}

export function readText(file, limit = MAX_BYTES) {
  return decodeText(readBytes(file, limit));
}

// Activation and legacy NRPT ownership both require intact JSONC. Keep I/O
// errors (including 409 and 413) distinct from invalid configuration data.
export function readConfigFile(file) {
  const bytes = readBytes(file, MAX_BYTES);
  try {
    const content = decodeText(bytes);
    return { content, config: parseConfig(content) };
  } catch {
    throw httpError(422, '配置须为合法 UTF-8 JSONC 且顶层为对象');
  }
}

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
  const relative = rel.replace(/\\/g, '/');
  if (/^\/|[:\0]/.test(relative)) throw httpError(400, 'Invalid relative path');
  const root = path.resolve(workDir);
  const rejectLink = file => {
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw httpError(400, '不允许目录或文件链接');
  };
  for (let dir = root; dir !== path.dirname(dir); dir = path.dirname(dir)) rejectLink(dir);
  // Walk the supplied components before normalization can erase a link/.. prefix.
  let full = root;
  for (const part of relative.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (full === root) throw httpError(400, 'Path escapes working directory');
      full = path.dirname(full);
      continue;
    }
    if (isWindows() && (/[. ]$|[<>?"*|\x01-\x1f]/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw httpError(400, '非法路径');
    full = path.join(full, part);
    rejectLink(full);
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

export function safeEntries(workDir, rel) {
  const dir = resolveSafePath(workDir, rel);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    const st = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    if (!st || (!st.isFile() && !st.isDirectory())) continue;
    entries.push({ name, type: st.isDirectory() ? 'directory' : 'file', bytes: st.size, mtime: st.mtimeMs });
  }
  return entries;
}

export function listWorkspaceConfigFiles(workDir) {
  const out = [];
  for (const sub of ['.', 'configs', 'confdir']) {
    try {
      for (const entry of safeEntries(workDir, sub)) {
        if (entry.type === 'file' && isCandidateConfigName(entry.name)) {
          out.push(sub === '.' ? entry.name : sub + '/' + entry.name);
        }
      }
    } catch { /* Do not follow linked or unreadable directories during discovery. */ }
  }
  out.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
  return out.length ? out : ['config.json'];
}

// 先准备并同步临时文件，允许 box4 在执行清链前完成全部可失败的准备工作。
export function prepareWrite(target, content, { createOnly = false } = {}) {
  // Only rollback supplies raw bytes. New text always goes through normalization.
  const clean = Buffer.isBuffer(content) ? content : normalizeLF(content);
  if (Buffer.byteLength(clean) > MAX_BYTES) throw httpError(413, '文件体积超限');
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  const exists = () => httpError(409, '方案名已存在', 'PROFILE_EXISTS');
  if (createOnly && st) throw exists();
  if (st && !st.isFile()) throw httpError(400, '写入目标不是普通文件');
  if (st && st.size > MAX_BYTES) throw httpError(413, '文件体积超限');
  const tmp = path.join(dir, `.write.${process.pid}.${crypto.randomUUID()}.tmp`);
  let pending = false;
  const discard = () => { if (pending) fs.rmSync(tmp, { force: true }); pending = false; };
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    pending = true;
    try {
      fs.writeFileSync(fd, clean, 'utf8');
      if (st && !isWindows()) {
        const created = fs.fstatSync(fd);
        if (created.uid !== st.uid || created.gid !== st.gid) fs.fchownSync(fd, st.uid, st.gid);
        fs.fchmodSync(fd, st.mode & 0o777);
      }
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    return {
      discard,
      commit() {
        if (createOnly) {
          // Publish the synced file without replacing even a concurrent external creator.
          try { publishExclusive(tmp, target); }
          catch (err) { if (err.code === 'EEXIST') throw exists(); throw err; }
          return;
        }
        const now = fs.lstatSync(target, { throwIfNoEntry: false });
        if (now?.ino !== st?.ino || now?.ctimeMs !== st?.ctimeMs || now?.size !== st?.size) {
          throw httpError(409, '写入前目标文件已变更');
        }
        fs.renameSync(tmp, target);
        pending = false;
      }
    };
  } catch (e) { discard(); throw e; }
}

export function atomicWrite(target, content, options) {
  const write = prepareWrite(target, content, options);
  try { write.commit(); } finally { write.discard(); }
}

function publishExclusive(tmp, target) {
  try { fs.linkSync(tmp, target); }
  catch (err) {
    // FAT and some mounted volumes lack hard links. Never use a replacing rename.
    if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EINVAL'].includes(err.code)) throw err;
    copyExclusive(tmp, target);
  }
}

function copyExclusive(src, dst) {
  // On EEXIST the destination belongs to someone else. Only remove our own copy.
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  try {
    const fd = fs.openSync(dst, 'r+');
    try {
      if (fs.fstatSync(fd).size > MAX_BYTES) throw httpError(413, '文件体积超限');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  } catch (err) {
    fs.rmSync(dst, { force: true });
    throw err;
  }
}

let backupSeq = 0;
export function uniqueBackupStamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}-${String(++backupSeq).padStart(8, '0')}`;
}

export function backupDir(workDir) {
  return resolveSafePath(workDir, '.editor-backups');
}

export function profilesDir(workDir) {
  return resolveSafePath(workDir, '.editor-profiles');
}

export function cleanProfileName(s) {
  return typeof s === 'string' ? s.replace(/\.json$/i, '') : '';
}

export function pruneBackups(dir, keep = 30, pinned = new Set()) {
  try {
    const files = [];
    for (const name of fs.readdirSync(dir)) {
      try {
        const st = fs.lstatSync(path.join(dir, name));
        if (st.isFile() && name.endsWith('.bak')) files.push({ name, mtime: st.mtimeMs });
      } catch { /* ignore concurrent delete */ }
    }
    if (files.length <= keep) return;
    files.sort((a, b) => Number(pinned.has(b.name)) - Number(pinned.has(a.name)) ||
      b.mtime - a.mtime || b.name.localeCompare(a.name));
    for (const old of files.slice(keep)) {
      try { fs.unlinkSync(path.join(dir, old.name)); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

export function readTailLines(filePath, tailCount = 150) {
  const count = Math.max(1, Math.min(1000, Number.isFinite(tailCount) ? Math.trunc(tailCount) : 150));
  if (!fs.existsSync(filePath)) return '';
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) return '';
  const maxRead = Math.min(stat.size, 256 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxRead);
    const bytesRead = fs.readSync(fd, buf, 0, maxRead, stat.size - maxRead);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    return lines.slice(-count).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

export function backupExisting(workDir, target, label = path.relative(workDir, target)) {
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile()) throw httpError(400, '备份目标不是普通文件');
  if (st.size > MAX_BYTES) throw httpError(413, '文件体积超限');
  const dir = backupDir(workDir);
  fs.mkdirSync(dir, { recursive: true });
  for (;;) {
    const name = `${label.replace(/[\\/]/g, '_')}.${uniqueBackupStamp()}.bak`;
    const dst = path.join(dir, name);
    try { copyExclusive(target, dst); }
    catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    return name;
  }
}

export function writeWithBackup(workDir, target, content) {
  const name = backupExisting(workDir, target);
  atomicWrite(target, content);
  if (name) pruneBackups(backupDir(workDir), 30, new Set([name]));
  return name;
}

// Validate escapes while scanning the original literals, including keys that
// JSON.parse would later discard as duplicates. Keep raw, unfinished drafts editable.
export function checkFileUnicode(file, content, status = 400) {
  if (/\.jsonc?(?:\.(?:[^/]+\.)?bak)?$/i.test(path.basename(file)) && content.includes('\\u')) {
    stripJsoncComments(content, status);
  }
}

export function readWorkspaceText(file) {
  const content = readText(file);
  checkFileUnicode(file, content, 422);
  return content;
}

function unicodeEscapeEnd(s, i, status) {
  const invalid = () => { throw httpError(status, '未配对的 UTF-16 代理项或无效 Unicode 转义'); };
  const unit = s.slice(i + 2, i + 6);
  if (!/^[0-9a-f]{4}$/i.test(unit)) invalid();
  const code = Number.parseInt(unit, 16);
  if (code < 0xd800 || code > 0xdfff) return i + 5;
  if (code >= 0xdc00 || !/^\\u[dD][c-fC-F][0-9a-fA-F]{2}$/.test(s.slice(i + 6, i + 12))) invalid();
  return i + 11;
}

// JSONC 仅允许注释和非空对象/数组末尾的单个逗号，保留字符串原文。
export function stripJsoncComments(src, unicodeOnlyStatus) {
  const s = normalizeLF(src);
  let out = '', start = 0, last = '', comma = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) {
      out += s.slice(start, i) + ' ';
      if (s[i + 1] === '/') {
        i = s.indexOf('\n', i + 2);
        if (i < 0) return out;
      } else {
        i = s.indexOf('*/', i + 2);
        if (i < 0 && unicodeOnlyStatus) return;
        if (i < 0) throw httpError(400, 'JSONC 块注释未闭合');
        i++;
      }
      start = i + 1;
      continue;
    }
    if (/[ \t\n]/.test(ch)) continue;
    if (ch === '"') {
      while (++i < s.length && s[i] !== '"') {
        if (s[i] === '\\') i = s[i + 1] === 'u' ? unicodeEscapeEnd(s, i, unicodeOnlyStatus ?? 400) : i + 1;
      }
    }
    if ((ch === '}' || ch === ']') && comma >= 0) {
      out = out.slice(0, comma);
      start = i;
    }
    comma = -1;
    if (ch === ',' && !['[', '{', ',', ':'].includes(last)) {
      out += s.slice(start, i);
      comma = out.length;
      start = i;
    }
    last = ch;
  }
  return out + s.slice(start);
}

export function parseConfig(content) {
  if (typeof content !== 'string') throw httpError(400, '缺少字符串 content');
  try {
    const obj = JSON.parse(stripJsoncComments(content));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch { /* 不回显配置片段 */ }
  throw httpError(400, '配置须为合法 JSONC 且顶层为对象');
}

export function detectLocalInboundProxy(workDir, configFile = 'config.json') {
  try {
    const cfg = parseConfig(readText(resolveSafeFilePath(workDir, configFile)));
    const inbs = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
    for (const type of ['mixed', 'http']) {
      for (const inb of inbs) {
        const port = Number(inb?.listen_port);
        if (String(inb?.type).toLowerCase() !== type || !Number.isInteger(port) || port < 1 || port > 65535) continue;
        if (inb.users?.length || inb.tls?.enabled) continue;
        const host = ['::', '::1'].includes(inb.listen) ? '[::1]' : '127.0.0.1';
        return `http://${host}:${port}`;
      }
    }
  } catch { /* 配置不可用时不猜测端口 */ }
  return '';
}
