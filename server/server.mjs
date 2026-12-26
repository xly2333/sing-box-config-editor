import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from './static-serve.mjs';
import { handleSubscription } from './routes-sub.mjs';
import { markWritten, workDirEpoch, workspaceSwitched } from './write-guard.mjs';
import {
  APP_VERSION, MAX_BYTES, PROJECT_ROOT, backupDir, httpError, pathKey, readText, writeWithBackup,
  isWindows, listWorkspaceConfigFiles, resolveSafeFilePath, resolveSafePath
} from './fs-utils.mjs';
import { detectBox4Info } from './box4.mjs';
import { controlService, findSingBoxBin, getCoreVersion, isSingBoxRunning, runSingBoxCheck } from './service.mjs';
import { handleBox4Route, handleLogsRoute, handleProfilesRoute } from './routes-extra.mjs';

function parseArgs(argv) {
  const out = {
    port: 9099,
    host: '127.0.0.1',
    dir: process.env.SINGBOX_DIR || '',
    boxRoot: process.env.BOX4_ROOT || process.env.BOX_ROOT || ''
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--port' || a === '-p') && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (Number.isInteger(p) && p > 0 && p <= 65535) out.port = p;
    } else if ((a === '--host' || a === '-H') && argv[i + 1]) out.host = argv[++i];
    else if ((a === '--dir' || a === '-d') && argv[i + 1]) out.dir = argv[++i];
    else if (a === '--box-root' && argv[i + 1]) out.boxRoot = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

function detectDefaultWorkDir() {
  if (args.dir && args.dir.trim()) return path.resolve(args.dir.trim());
  const candidates = [process.cwd(), PROJECT_ROOT, path.dirname(PROJECT_ROOT), '/data/adb/box/sing-box', '/data/adb/box4/sing-box', '/etc/sing-box'];
  for (const c of candidates) {
    try { if (fs.existsSync(path.join(c, 'config.json'))) return path.resolve(c); } catch { /* ignore */ }
  }
  return process.cwd();
}

let currentWorkDir = detectDefaultWorkDir();
let mutationQueue = Promise.resolve();
const enqueueMutation = (fn) => {
  const next = mutationQueue.then(fn, fn);
  mutationQueue = next.catch(() => {});
  return next;
};

function isLoopbackHost(h) {
  const clean = String(h || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return clean === '' || clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

function parseHostname(hostHeader) {
  try {
    return new URL(`http://${String(hostHeader || '').trim()}`).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch { return ''; }
}

function isTrustedRequest(req) {
  const listeningLoopback = isLoopbackHost(args.host);
  const reqHost = parseHostname(req.headers.host);
  if (listeningLoopback && reqHost && !isLoopbackHost(reqHost)) return false;
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const sfs = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
  if (!req.headers.origin) return true;
  try {
    const oh = new URL(req.headers.origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (listeningLoopback) return isLoopbackHost(oh);
    return isLoopbackHost(oh) || (reqHost && oh === reqHost);
  } catch { return false; }
}

function validateString(key, value) {
  // In Unicode mode a valid pair is a single code point outside this range.
  const lone = /[\uD800-\uDFFF]/u;
  if (lone.test(key) || (typeof value === 'string' && lone.test(value))) throw httpError(400, 'Invalid Unicode');
  return value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > MAX_BYTES) {
        settled = true; chunks.length = 0;
        reject(Object.assign(new Error('Payload too large (>16MB)'), { statusCode: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        const body = raw ? JSON.parse(raw, validateString) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'Expected object');
        resolve(body);
      } catch {
        reject(httpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(JSON.stringify(data));
}

function checkWorkspace(workDir, req, body) {
  let header = req.headers['x-sb-workdir'];
  // httpBridge encodes non-ASCII paths for the ByteString-only Fetch header.
  if (/[^\x20-\x7e]/.test(currentWorkDir) && typeof header === 'string') {
    try { header = decodeURIComponent(header); } catch { /* fail the comparison below */ }
  }
  for (const expected of [workDir, header, body.expectedWorkDir]) {
    if (expected === undefined) continue;
    if (typeof expected !== 'string' || !expected.trim() || pathKey(expected.trim()) !== pathKey(currentWorkDir)) {
      throw httpError(409, 'workDir mismatch', 'WORKSPACE_MISMATCH');
    }
  }
}

const server = http.createServer(async (req, res) => {
  let readDir;
  try {
    let url;
    try { url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`); } catch {
      return sendJson(res, 400, { error: 'Malformed request URL or Host header' });
    }
    const pathname = url.pathname;
    if (pathname.startsWith('/api/') && !isTrustedRequest(req)) {
      return sendJson(res, 403, { error: 'Forbidden cross-origin or untrusted Host request' });
    }
    const workDir = currentWorkDir;
    const epoch = workDirEpoch;
    if (pathname.startsWith('/api/')) readDir = workDir;
    const body = req.method === 'POST' && pathname.startsWith('/api/') ? await readBody(req) : {};
    const guard = () => checkWorkspace(workDir, req, body);
    const mutate = (fn, checkWrite) => enqueueMutation(() => { checkWrite?.(); guard(); return fn(); });
    if (readDir) guard();
    if (req.method === 'POST') {
      if (pathname === '/api/sub/fetch') {
        return await handleSubscription(body, res, workDir, args.boxRoot, mutate, sendJson, epoch);
      }
      return await mutate(() => route(req, res, url, workDir, body));
    }
    return await route(req, res, url, workDir, body);
  } catch (err) {
    if (res.headersSent) {
      if (!res.writableEnded) res.destroy();
      return;
    }
    if (res.destroyed) return;
    const status = err.statusCode || 500;
    const conflict = ['WORKSPACE_MISMATCH', 'STALE_WRITE'].includes(err.responseCode);
    sendJson(res, status, {
      ok: false, code: err.responseCode, workDir: conflict ? currentWorkDir : readDir,
      error: status === 500 ? '服务器操作失败，请检查文件及权限' : err.message
    });
  }
});

async function route(req, res, url, workDir, body) {
  const pathname = url.pathname;
  if (pathname === '/api/env' && req.method === 'GET') {
    const identity = { adapter: 'http', backend: 'node-portable', version: APP_VERSION, workDir };
    if (url.searchParams.get('probe') === 'identity') return sendJson(res, 200, identity);
    const bin = findSingBoxBin(workDir, args.boxRoot);
    const b4 = detectBox4Info(workDir, args.boxRoot);
    const [coreVersion, running] = await Promise.all([getCoreVersion(bin), isSingBoxRunning(workDir, bin)]);
    return sendJson(res, 200, {
      ...identity,
      platform: isWindows() ? 'windows' : (b4 ? 'android' : process.platform),
      configFiles: listWorkspaceConfigFiles(workDir),
      binPath: bin, coreVersion, running,
      hasStartVbs: fs.existsSync(path.join(workDir, 'sing-box.start.vbs')),
      hasStopVbs: fs.existsSync(path.join(workDir, 'sing-box.stop.vbs')),
      box4: b4
    });
  }
  if (pathname === '/api/env/workdir' && req.method === 'POST') {
    const rawDir = String(body.workDir || '').trim();
    if (!rawDir) return sendJson(res, 400, { error: '目录路径不能为空' });
    let nextDir = path.resolve(rawDir);
    if (!fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) return sendJson(res, 400, { error: `目录不存在: ${nextDir}` });
    if (!fs.existsSync(path.join(nextDir, 'config.json')) && fs.existsSync(path.join(nextDir, 'sing-box', 'config.json'))) {
      nextDir = path.join(nextDir, 'sing-box');
    }
    currentWorkDir = nextDir;
    workspaceSwitched();
    return sendJson(res, 200, { ok: true, workDir: currentWorkDir });
  }
  if (pathname === '/api/fs/configs' && req.method === 'GET') return sendJson(res, 200, { files: listWorkspaceConfigFiles(workDir) });
  if (pathname === '/api/fs/list' && req.method === 'GET') {
    const rel = url.searchParams.get('rel') || '.';
    const target = rel === '.' ? workDir : resolveSafePath(workDir, rel);
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return sendJson(res, 200, { entries: [] });
    const entries = fs.readdirSync(target, { withFileTypes: true }).map((d) => {
      const p = path.join(target, d.name);
      let bytes = 0, mtime = 0, isDir = d.isDirectory();
      try { const s = fs.statSync(p); bytes = s.size; mtime = s.mtimeMs; isDir = s.isDirectory(); } catch { /* ignore */ }
      return { name: d.name, type: isDir ? 'directory' : 'file', bytes, mtime };
    });
    return sendJson(res, 200, { entries });
  }
  if (pathname === '/api/fs/read' && req.method === 'GET') {
    const rel = url.searchParams.get('rel') || '';
    const full = resolveSafeFilePath(workDir, rel);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat) return sendJson(res, 404, { workDir, error: `文件不存在: ${rel}` });
    if (stat.isDirectory()) return sendJson(res, 400, { workDir, error: `目标路径是目录: ${rel}` });
    return sendJson(res, 200, { workDir, rel, content: readText(full), bytes: stat.size, mtime: stat.mtimeMs });
  }
  if ((pathname === '/api/fs/write' || pathname === '/api/file') && req.method === 'POST') {
    const { rel, content } = body;
    if (typeof content !== 'string' || !content.trim()) return sendJson(res, 400, { ok: false, error: 'content 必须是非空字符串' });
    const full = resolveSafeFilePath(workDir, rel);
    const canonRel = path.relative(path.resolve(workDir), full).replace(/\\/g, '/');
    const isDataSubdir = canonRel.toLowerCase().startsWith('source/') || canonRel.toLowerCase().startsWith('ruleset/');
    let checkResult = null;
    if (body.checkBeforeWrite && !isDataSubdir) {
      checkResult = await runSingBoxCheck(workDir, args.boxRoot, content);
      if (!checkResult.ok && !checkResult.skipped) {
        return sendJson(res, 422, { ok: false, rel, error: 'sing-box check 未通过，已阻止写入', check: checkResult });
      }
    }
    const backupName = writeWithBackup(workDir, full, content);
    markWritten(full);
    return sendJson(res, 200, { ok: true, rel, backupName, check: checkResult });
  }
  if (pathname === '/api/backups' && req.method === 'GET') {
    const bdir = backupDir(workDir);
    if (!fs.existsSync(bdir)) return sendJson(res, 200, { workDir, backups: [] });
    const backups = [];
    for (const name of fs.readdirSync(bdir)) {
      try {
        const s = fs.statSync(path.join(bdir, name));
        if (!s.isDirectory()) backups.push({ name, bytes: s.size, mtime: s.mtimeMs });
      } catch { /* ignore */ }
    }
    backups.sort((a, b) => b.mtime - a.mtime);
    return sendJson(res, 200, { workDir, backups });
  }
  if (pathname === '/api/backups/read' && req.method === 'GET') {
    const name = path.basename(url.searchParams.get('name') || '');
    if (!name || name === '.' || name === '..') return sendJson(res, 404, { workDir, error: '备份不存在' });
    const full = resolveSafeFilePath(backupDir(workDir), name);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return sendJson(res, 404, { workDir, error: '备份不存在' });
    return sendJson(res, 200, { workDir, name, content: readText(full) });
  }
  if (pathname === '/api/core/check' && req.method === 'POST') {
    return sendJson(res, 200, await runSingBoxCheck(workDir, args.boxRoot, String(body.content ?? '')));
  }
  if (pathname === '/api/service' && req.method === 'POST') {
    return sendJson(res, 200, await controlService(workDir, args.boxRoot, String(body.action || 'status'), String(body.configFile || 'config.json')));
  }
  if (pathname.startsWith('/api/profiles')) return await handleProfilesRoute(req, res, pathname, workDir, args.boxRoot, body, sendJson);
  if (pathname === '/api/box4/extra' || pathname === '/api/box4/fix-cgnat' || pathname === '/api/box4/update') {
    return await handleBox4Route(req, res, pathname, workDir, args.boxRoot, body, sendJson);
  }
  if (pathname === '/api/logs' && req.method === 'GET') return handleLogsRoute(url, res, workDir, args.boxRoot, sendJson);
  if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'API endpoint not found' });
  return serveStatic(res, pathname, String(req.headers['accept-encoding'] || ''));
}

server.listen(args.port, args.host, () => {
  console.log(`[sing-box-edit ${APP_VERSION}] HTTP listening at http://${args.host}:${args.port}`);
  console.log(`[sing-box-edit] Working directory: ${currentWorkDir}`);
});
