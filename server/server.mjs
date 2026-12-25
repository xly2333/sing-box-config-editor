import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  APP_VERSION, DIST_DIR, PROJECT_ROOT, atomicWrite, backupDir,
  isWindows, listWorkspaceConfigFiles, pruneBackups,
  resolveSafeFilePath, resolveSafePath, uniqueBackupStamp
} from './fs-utils.mjs';
import { detectBox4Info } from './box4.mjs';
import { controlService, findSingBoxBin, getCoreVersion, isSingBoxRunning, runSingBoxCheck } from './service.mjs';
import { convertSubBody, parseUserinfoHeader } from './sub-convert.mjs';
import { fetchSubWithFallback } from './sub-fetch.mjs';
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > 16 * 1024 * 1024) {
        settled = true; req.destroy();
        reject(Object.assign(new Error('Payload too large (>16MB)'), { statusCode: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(Object.assign(new Error(`Invalid JSON body: ${e.message}`), { statusCode: 400 }));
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

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'
};

const GZIP_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg']);
const gzCache = new Map();

function serveStatic(res, pathname, acceptEncoding = '') {
  let decoded = '/';
  try { decoded = decodeURIComponent(pathname || '/'); } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad Request'); return;
  }
  if (decoded.includes('\0') || /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(decoded)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Forbidden'); return;
  }
  const distRoot = path.resolve(DIST_DIR);
  const rel = (decoded === '/' ? '/index.html' : decoded).replace(/^[/\\]+/, '');
  let filePath = path.resolve(distRoot, rel);
  const distPrefix = distRoot.endsWith(path.sep) ? distRoot : distRoot + path.sep;
  if (filePath !== distRoot && !filePath.startsWith(distPrefix)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Forbidden'); return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) filePath = path.join(distRoot, 'index.html');
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Web UI not built yet. Run: npm run build'); return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const isAsset = filePath.startsWith(path.join(distRoot, 'assets') + path.sep);
  const st = fs.statSync(filePath);
  const gzip = GZIP_EXT.has(ext) && st.size >= 1024 && /\bgzip\b/.test(acceptEncoding);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Vary': 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
  });
  if (gzip) {
    const key = `${filePath}|${st.mtimeMs}|${st.size}`;
    let body = gzCache.get(key);
    if (!body) { body = zlib.gzipSync(fs.readFileSync(filePath), { level: 9 }); gzCache.set(key, body); }
    res.end(body);
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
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

    if (pathname === '/api/env' && req.method === 'GET') {
      const bin = findSingBoxBin(workDir, args.boxRoot);
      const b4 = detectBox4Info(workDir, args.boxRoot);
      const [coreVersion, running] = await Promise.all([getCoreVersion(bin), isSingBoxRunning(b4?.binName || 'sing-box')]);
      return sendJson(res, 200, {
        adapter: 'http', backend: 'node-portable', version: APP_VERSION,
        platform: isWindows() ? 'windows' : (b4 ? 'android' : process.platform),
        workDir, configFiles: listWorkspaceConfigFiles(workDir),
        binPath: bin, coreVersion, running,
        hasStartVbs: fs.existsSync(path.join(workDir, 'sing-box.start.vbs')),
        hasStopVbs: fs.existsSync(path.join(workDir, 'sing-box.stop.vbs')),
        box4: b4
      });
    }
    if (pathname === '/api/env/workdir' && req.method === 'POST') {
      const body = await readBody(req);
      const rawDir = String(body.workDir || '').trim();
      if (!rawDir) return sendJson(res, 400, { error: '目录路径不能为空' });
      let nextDir = path.resolve(rawDir);
      if (!fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) return sendJson(res, 400, { error: `目录不存在: ${nextDir}` });
      if (!fs.existsSync(path.join(nextDir, 'config.json')) && fs.existsSync(path.join(nextDir, 'sing-box', 'config.json'))) {
        nextDir = path.join(nextDir, 'sing-box');
      }
      currentWorkDir = nextDir;
      return sendJson(res, 200, { ok: true, workDir: currentWorkDir });
    }
    if (pathname === '/api/fs/configs' && req.method === 'GET') return sendJson(res, 200, { files: listWorkspaceConfigFiles(workDir) });
    if (pathname === '/api/fs/list' && req.method === 'GET') {
      const rel = url.searchParams.get('rel') || '.';
      const target = rel === '.' ? workDir : resolveSafePath(workDir, rel);
      if (!fs.existsSync(target)) return sendJson(res, 200, { entries: [] });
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
      if (!fs.existsSync(full)) return sendJson(res, 404, { error: `文件不存在: ${rel}` });
      const stat = fs.statSync(full);
      if (stat.isDirectory()) return sendJson(res, 400, { error: `目标路径是目录: ${rel}` });
      return sendJson(res, 200, { rel, content: fs.readFileSync(full, 'utf8'), bytes: stat.size, mtime: stat.mtimeMs });
    }
    if (pathname === '/api/fs/write' && req.method === 'POST') {
      const body = await readBody(req);
      const rel = String(body.rel || ''), content = String(body.content ?? '');
      const doBackup = body.backup !== false, doCheck = Boolean(body.checkBeforeWrite);
      const full = resolveSafeFilePath(workDir, rel);
      const canonRel = path.relative(path.resolve(workDir), full).replace(/\\/g, '/');
      const isDataSubdir = canonRel.toLowerCase().startsWith('source/') || canonRel.toLowerCase().startsWith('ruleset/');
      let checkResult = null;
      if (doCheck && !isDataSubdir) {
        checkResult = await runSingBoxCheck(workDir, args.boxRoot, content);
        if (!checkResult.ok && !checkResult.skipped) {
          return sendJson(res, 422, { ok: false, error: 'sing-box check 未通过，已阻止写入', check: checkResult });
        }
      }
      let backupName = null;
      if (doBackup && fs.existsSync(full)) {
        const bdir = backupDir(workDir);
        fs.mkdirSync(bdir, { recursive: true });
        backupName = `${canonRel.replace(/[\\/]/g, '_')}.${uniqueBackupStamp()}.bak`;
        fs.copyFileSync(full, path.join(bdir, backupName));
        pruneBackups(bdir, 30);
      }
      atomicWrite(full, content);
      return sendJson(res, 200, { ok: true, rel, backupName, check: checkResult });
    }
    if (pathname === '/api/backups' && req.method === 'GET') {
      const bdir = backupDir(workDir);
      if (!fs.existsSync(bdir)) return sendJson(res, 200, { backups: [] });
      const backups = [];
      for (const name of fs.readdirSync(bdir)) {
        try {
          const s = fs.statSync(path.join(bdir, name));
          if (!s.isDirectory()) backups.push({ name, bytes: s.size, mtime: s.mtimeMs });
        } catch { /* ignore */ }
      }
      backups.sort((a, b) => b.mtime - a.mtime);
      return sendJson(res, 200, { backups });
    }
    if (pathname === '/api/backups/read' && req.method === 'GET') {
      const name = path.basename(url.searchParams.get('name') || '');
      if (!name || name === '.' || name === '..') return sendJson(res, 404, { error: '备份不存在' });
      const full = path.join(backupDir(workDir), name);
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return sendJson(res, 404, { error: '备份不存在' });
      return sendJson(res, 200, { name, content: fs.readFileSync(full, 'utf8') });
    }
    if (pathname === '/api/core/check' && req.method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, await runSingBoxCheck(workDir, args.boxRoot, String(body.content ?? '')));
    }
    if (pathname === '/api/service' && req.method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 200, await enqueueMutation(() => controlService(workDir, args.boxRoot, String(body.action || 'status'), String(body.configFile || 'config.json'))));
    }
    if (pathname === '/api/sub/fetch' && req.method === 'POST') {
      const body = await readBody(req);
      const u = String(body.url || body.URL || '').trim();
      if (!u.startsWith('http://') && !u.startsWith('https://')) return sendJson(res, 400, { ok: false, error: '订阅链接须以 http:// 或 https:// 开头' });
      const b4 = detectBox4Info(workDir, args.boxRoot);
      let subResp;
      try {
        subResp = await fetchSubWithFallback(u, body.proxyUrl || body.ProxyURL || '', workDir, () => isSingBoxRunning(b4?.binName || 'sing-box'));
      } catch (e) {
        return sendJson(res, e.statusCode || 502, { ok: false, error: `拉取失败: ${e?.message || e}` });
      }
      if (subResp.status < 200 || subResp.status >= 300) return sendJson(res, 502, { ok: false, error: `订阅服务器返回 HTTP ${subResp.status}` });
      const ui = String(subResp.headers['subscription-userinfo'] || '');
      const { format, obs } = convertSubBody(subResp.text);
      if (!obs.length) return sendJson(res, 422, { ok: false, error: '未解析出有效节点（支持 sing-box / Xray / Clash YAML / Base64 / 分享链接）' });
      const out = (ui.trim() ? `# ${ui.trim()}\n` : '') + JSON.stringify({ outbounds: obs }, null, 2) + '\n';
      let rel = String(body.savePath || body.SavePath || '').trim();
      const tag = String(body.tag || body.Tag || '').trim();
      if (!rel && tag) rel = `source/${path.basename(tag)}.json`;
      if (rel) atomicWrite(resolveSafeFilePath(workDir, rel.replace(/^\.\//, '')), out);
      return sendJson(res, 200, { ok: true, format, nodeCount: obs.length, meta: parseUserinfoHeader(ui), savedPath: rel, content: out });
    }
    if (pathname.startsWith('/api/profiles')) return await handleProfilesRoute(req, res, pathname, workDir, args.boxRoot, readBody, sendJson);
    if (pathname === '/api/box4/extra' || pathname === '/api/box4/fix-cgnat' || pathname === '/api/box4/update') {
      return await handleBox4Route(req, res, pathname, workDir, args.boxRoot, enqueueMutation, readBody, sendJson);
    }
    if (pathname === '/api/logs' && req.method === 'GET') return handleLogsRoute(url, res, workDir, args.boxRoot, sendJson);
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'API endpoint not found' });
    serveStatic(res, pathname, String(req.headers['accept-encoding'] || ''));
  } catch (err) {
    sendJson(res, err?.statusCode || 500, { error: err?.message || String(err) });
  }
});

server.listen(args.port, args.host, () => {
  console.log(`[sing-box-edit ${APP_VERSION}] HTTP listening at http://${args.host}:${args.port}`);
  console.log(`[sing-box-edit] Working directory: ${currentWorkDir}`);
});
