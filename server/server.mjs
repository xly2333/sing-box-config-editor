import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');

function parseArgs(argv) {
  const out = { port: 7523, host: '127.0.0.1', dir: process.env.SINGBOX_DIR || '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--port' || a === '-p') && argv[i + 1]) out.port = Number(argv[++i]);
    else if ((a === '--host' || a === '-H') && argv[i + 1]) out.host = argv[++i];
    else if ((a === '--dir' || a === '-d') && argv[i + 1]) out.dir = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

function detectDefaultWorkDir() {
  const candidates = [
    args.dir,
    process.cwd(),
    PROJECT_ROOT,
    path.dirname(PROJECT_ROOT),
    '/data/adb/box/sing-box',
    '/etc/sing-box'
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(path.join(c, 'config.json'))) return path.resolve(c);
    } catch {
      // ignore
    }
  }
  return args.dir ? path.resolve(args.dir) : process.cwd();
}

let currentWorkDir = detectDefaultWorkDir();

function isWindows() {
  return process.platform === 'win32';
}

function findSingBoxBin(workDir) {
  const exe = isWindows() ? 'sing-box.exe' : 'sing-box';
  const candidates = [
    path.join(workDir, exe),
    path.join(path.dirname(workDir), 'bin', exe),
    '/data/adb/box/bin/sing-box'
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveSafePath(rel) {
  if (!rel || typeof rel !== 'string') throw new Error('Invalid relative path');
  const cleaned = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(currentWorkDir, cleaned);
  const rootNorm = path.resolve(currentWorkDir);
  if (full !== rootNorm && !full.startsWith(rootNorm + path.sep)) {
    throw new Error('Path escapes working directory');
  }
  return full;
}

function formatTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function backupDir() {
  return path.join(currentWorkDir, '.editor-backups');
}

function pruneBackups(dir, keep = 30) {
  try {
    const files = fs.readdirSync(dir)
      .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of files.slice(keep)) {
      fs.unlinkSync(path.join(dir, old.name));
    }
  } catch {
    // ignore
  }
}

async function runSingBoxCheck(content) {
  const bin = findSingBoxBin(currentWorkDir);
  if (!bin) {
    return { ok: false, skipped: true, output: '未找到 sing-box 可执行文件，跳过内核预检。' };
  }
  const tmpName = `.config.check.${Date.now()}.tmp.json`;
  const tmpPath = path.join(currentWorkDir, tmpName);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    const { stdout, stderr } = await execFileAsync(
      bin,
      ['check', '-D', currentWorkDir, '-c', tmpPath, '--disable-color'],
      { cwd: currentWorkDir, timeout: 15000, windowsHide: true }
    );
    const out = [stdout, stderr].filter(Boolean).join('\n').trim();
    return { ok: true, output: out || 'sing-box check 通过（0 错误）' };
  } catch (err) {
    const out = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim();
    return { ok: false, output: out || 'sing-box check 失败' };
  } finally {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  }
}

async function getCoreVersion(bin) {
  if (!bin) return null;
  try {
    const { stdout } = await execFileAsync(bin, ['version'], { timeout: 5000, windowsHide: true });
    const first = stdout.split(/\r?\n/).find((l) => l.trim().startsWith('sing-box version'));
    return first ? first.trim() : stdout.trim().split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

async function isSingBoxRunning() {
  try {
    if (isWindows()) {
      const { stdout } = await execFileAsync(
        'tasklist.exe',
        ['/FI', 'IMAGENAME eq sing-box.exe', '/NH'],
        { timeout: 5000, windowsHide: true }
      );
      return /sing-box\.exe/i.test(stdout);
    }
    const { stdout } = await execFileAsync('pgrep', ['-x', 'sing-box'], { timeout: 5000 });
    return Boolean(stdout.trim());
  } catch {
    return false;
  }
}

async function controlService(action) {
  const startVbs = path.join(currentWorkDir, 'sing-box.start.vbs');
  const stopVbs = path.join(currentWorkDir, 'sing-box.stop.vbs');
  const bin = findSingBoxBin(currentWorkDir);

  if (action === 'status') {
    const running = await isSingBoxRunning();
    return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
  }

  if (isWindows()) {
    if (action === 'start') {
      if (fs.existsSync(startVbs)) {
        const child = spawn('wscript.exe', [startVbs], { cwd: currentWorkDir, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        return { ok: true, message: '已调用 sing-box.start.vbs（含 NRPT 防泄漏规则）启动' };
      }
      if (!bin) return { ok: false, message: '未找到 sing-box.exe' };
      const child = spawn(bin, ['run', '-D', currentWorkDir, '-c', path.join(currentWorkDir, 'config.json')], {
        cwd: currentWorkDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
      return { ok: true, message: '已直接启动 sing-box.exe' };
    }
    if (action === 'stop') {
      if (fs.existsSync(stopVbs)) {
        const child = spawn('wscript.exe', [stopVbs], { cwd: currentWorkDir, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        return { ok: true, message: '已调用 sing-box.stop.vbs（含清理 NRPT，如弹出 UAC 请确认）' };
      }
      await execFileAsync('taskkill.exe', ['/F', '/IM', 'sing-box.exe'], { windowsHide: true }).catch(() => {});
      return { ok: true, message: '已尝试终止 sing-box.exe' };
    }
    if (action === 'restart') {
      if (fs.existsSync(stopVbs)) {
        await new Promise((resolve) => {
          const c = spawn('wscript.exe', [stopVbs], { cwd: currentWorkDir, stdio: 'ignore', windowsHide: true });
          c.on('exit', resolve);
          c.on('error', resolve);
        });
        await new Promise((r) => setTimeout(r, 2500));
      } else {
        await execFileAsync('taskkill.exe', ['/F', '/IM', 'sing-box.exe'], { windowsHide: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 800));
      }
      return controlService('start');
    }
  }

  return { ok: false, message: `当前平台暂未配置自动 ${action}，请在终端或服务管理器操作。` };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 16 * 1024 * 1024) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel).replace(/\.\./g, '');
  let filePath = path.join(DIST_DIR, rel);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Web UI not built yet. Run: npm run build');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

function readTailLines(filePath, tailCount = 150) {
  if (!fs.existsSync(filePath)) return '';
  const stat = fs.statSync(filePath);
  const maxRead = Math.min(stat.size, 256 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxRead);
    fs.readSync(fd, buf, 0, maxRead, stat.size - maxRead);
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    return lines.slice(-tailCount).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname;

  try {
    if (pathname === '/api/env' && req.method === 'GET') {
      const bin = findSingBoxBin(currentWorkDir);
      const [coreVersion, running] = await Promise.all([getCoreVersion(bin), isSingBoxRunning()]);
      return sendJson(res, 200, {
        adapter: 'http',
        platform: isWindows() ? 'windows' : process.platform,
        workDir: currentWorkDir,
        binPath: bin,
        coreVersion,
        running,
        hasStartVbs: fs.existsSync(path.join(currentWorkDir, 'sing-box.start.vbs')),
        hasStopVbs: fs.existsSync(path.join(currentWorkDir, 'sing-box.stop.vbs')),
        box4: null
      });
    }

    if (pathname === '/api/env/workdir' && req.method === 'POST') {
      const body = await readBody(req);
      const nextDir = path.resolve(String(body.workDir || '').trim());
      if (!nextDir || !fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) {
        return sendJson(res, 400, { error: `目录不存在: ${nextDir}` });
      }
      currentWorkDir = nextDir;
      return sendJson(res, 200, { ok: true, workDir: currentWorkDir });
    }

    if (pathname === '/api/fs/list' && req.method === 'GET') {
      const rel = url.searchParams.get('rel') || '.';
      const target = rel === '.' ? currentWorkDir : resolveSafePath(rel);
      if (!fs.existsSync(target)) return sendJson(res, 200, { entries: [] });
      const entries = fs.readdirSync(target, { withFileTypes: true }).map((d) => {
        const p = path.join(target, d.name);
        let bytes = 0;
        let mtime = 0;
        try {
          const s = fs.statSync(p);
          bytes = s.size;
          mtime = s.mtimeMs;
        } catch { /* ignore */ }
        return { name: d.name, type: d.isDirectory() ? 'directory' : 'file', bytes, mtime };
      });
      return sendJson(res, 200, { entries });
    }

    if (pathname === '/api/fs/read' && req.method === 'GET') {
      const rel = url.searchParams.get('rel') || '';
      const full = resolveSafePath(rel);
      if (!fs.existsSync(full)) return sendJson(res, 404, { error: `文件不存在: ${rel}` });
      const stat = fs.statSync(full);
      const content = fs.readFileSync(full, 'utf8');
      return sendJson(res, 200, { rel, content, bytes: stat.size, mtime: stat.mtimeMs });
    }

    if (pathname === '/api/fs/write' && req.method === 'POST') {
      const body = await readBody(req);
      const rel = String(body.rel || '');
      const content = String(body.content ?? '');
      const doBackup = body.backup !== false;
      const doCheck = Boolean(body.checkBeforeWrite);
      const full = resolveSafePath(rel);

      let checkResult = null;
      if (doCheck && path.basename(full).toLowerCase() === 'config.json') {
        checkResult = await runSingBoxCheck(content);
        if (!checkResult.ok && !checkResult.skipped) {
          return sendJson(res, 422, { ok: false, error: 'sing-box check 未通过，已阻止写入', check: checkResult });
        }
      }

      let backupName = null;
      if (doBackup && fs.existsSync(full)) {
        const bdir = backupDir();
        fs.mkdirSync(bdir, { recursive: true });
        const safeBase = rel.replace(/[\\/]/g, '_');
        backupName = `${safeBase}.${formatTimestamp()}.bak`;
        fs.copyFileSync(full, path.join(bdir, backupName));
        pruneBackups(bdir, 30);
      }

      fs.mkdirSync(path.dirname(full), { recursive: true });
      const tmp = `${full}.write.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, content, 'utf8');
      fs.renameSync(tmp, full);
      return sendJson(res, 200, { ok: true, rel, backupName, check: checkResult });
    }

    if (pathname === '/api/backups' && req.method === 'GET') {
      const bdir = backupDir();
      if (!fs.existsSync(bdir)) return sendJson(res, 200, { backups: [] });
      const backups = fs.readdirSync(bdir)
        .map((name) => {
          const s = fs.statSync(path.join(bdir, name));
          return { name, bytes: s.size, mtime: s.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      return sendJson(res, 200, { backups });
    }

    if (pathname === '/api/backups/read' && req.method === 'GET') {
      const name = path.basename(url.searchParams.get('name') || '');
      const full = path.join(backupDir(), name);
      if (!name || !fs.existsSync(full)) return sendJson(res, 404, { error: '备份不存在' });
      return sendJson(res, 200, { name, content: fs.readFileSync(full, 'utf8') });
    }

    if (pathname === '/api/core/check' && req.method === 'POST') {
      const body = await readBody(req);
      const result = await runSingBoxCheck(String(body.content ?? ''));
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/service' && req.method === 'POST') {
      const body = await readBody(req);
      const result = await controlService(String(body.action || 'status'));
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/logs' && req.method === 'GET') {
      const tail = Math.min(Number(url.searchParams.get('tail') || 150), 1000);
      const rel = url.searchParams.get('rel') || '';
      const candidates = [];
      if (rel) {
        candidates.push(rel);
      } else {
        candidates.push('sing-box.log');
        const logDir = path.join(currentWorkDir, 'log');
        if (fs.existsSync(logDir)) {
          const sub = fs.readdirSync(logDir)
            .filter((f) => f.endsWith('.log'))
            .map((f) => ({ f, m: fs.statSync(path.join(logDir, f)).mtimeMs }))
            .sort((a, b) => b.m - a.m);
          for (const item of sub.slice(0, 5)) candidates.push(`log/${item.f}`);
        }
      }
      const available = [];
      for (const c of ['sing-box.log']) {
        if (fs.existsSync(path.join(currentWorkDir, c))) available.push(c);
      }
      const logDir = path.join(currentWorkDir, 'log');
      if (fs.existsSync(logDir)) {
        const sub = fs.readdirSync(logDir)
          .filter((f) => f.endsWith('.log'))
          .map((f) => ({ f, m: fs.statSync(path.join(logDir, f)).mtimeMs }))
          .sort((a, b) => b.m - a.m);
        for (const item of sub.slice(0, 8)) available.push(`log/${item.f}`);
      }
      const chosen = candidates.find((c) => fs.existsSync(resolveSafePath(c)));
      const content = chosen ? readTailLines(resolveSafePath(chosen), tail) : '';
      return sendJson(res, 200, { file: chosen || null, available, content });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'API endpoint not found' });
    }

    serveStatic(req, res, pathname);
  } catch (err) {
    sendJson(res, 500, { error: err?.message || String(err) });
  }
});

server.listen(args.port, args.host, () => {
  console.log(`[sing-box-edit] HTTP listening at http://${args.host}:${args.port}`);
  console.log(`[sing-box-edit] Working directory: ${currentWorkDir}`);
});
