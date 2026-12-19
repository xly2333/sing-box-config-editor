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
const APP_VERSION = 'v1.2.1';

function parseArgs(argv) {
  const out = { port: 9099, host: '127.0.0.1', dir: process.env.SINGBOX_DIR || '', boxRoot: process.env.BOX4_ROOT || '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--port' || a === '-p') && argv[i + 1]) out.port = Number(argv[++i]);
    else if ((a === '--host' || a === '-H') && argv[i + 1]) out.host = argv[++i];
    else if ((a === '--dir' || a === '-d') && argv[i + 1]) out.dir = argv[++i];
    else if (a === '--box-root' && argv[i + 1]) out.boxRoot = argv[++i];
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
  if (!rel || typeof rel !== 'string' || !rel.trim()) throw new Error('Invalid relative path');
  const cleaned = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const rootNorm = path.resolve(currentWorkDir);
  const full = path.resolve(rootNorm, cleaned);
  if (full !== rootNorm && !full.startsWith(rootNorm + path.sep)) {
    throw new Error('Path escapes working directory');
  }
  return full;
}

function atomicWrite(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  let mode = 0o644;
  try {
    if (fs.existsSync(targetPath)) mode = fs.statSync(targetPath).mode;
  } catch { /* ignore */ }
  const tmp = `${targetPath}.write.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode });
  try {
    fs.renameSync(tmp, targetPath);
  } catch {
    try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath); } catch { /* ignore */ }
    fs.renameSync(tmp, targetPath);
  }
}

function formatTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function backupDir() {
  return path.join(currentWorkDir, '.editor-backups');
}

function profilesDir() {
  return path.join(currentWorkDir, '.editor-profiles');
}

function cleanProfileName(s) {
  return String(s || '').trim().replace(/[/\\]/g, '_').replace(/\.\./g, '').replace(/\.json$/i, '').trim();
}

function pruneBackups(dir, keep = 30) {
  try {
    const files = fs.readdirSync(dir)
      .filter((name) => !fs.statSync(path.join(dir, name)).isDirectory())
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
  const tmpName = `.config.check.${process.pid}.${Date.now()}.tmp.json`;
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

async function controlService(rawAction) {
  const action = rawAction === 'emergency-recover' ? 'recover' : rawAction;
  const startVbs = path.join(currentWorkDir, 'sing-box.start.vbs');
  const stopVbs = path.join(currentWorkDir, 'sing-box.stop.vbs');
  const bin = findSingBoxBin(currentWorkDir);

  if (action === 'status') {
    const running = await isSingBoxRunning();
    return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
  }

  if ((action === 'start' || action === 'restart') && fs.existsSync(path.join(currentWorkDir, 'config.json'))) {
    const chk = await runSingBoxCheck(fs.readFileSync(path.join(currentWorkDir, 'config.json'), 'utf8'));
    if (!chk.ok && !chk.skipped) {
      return { ok: false, message: `sing-box check 未通过，已中止：\n${chk.output}` };
    }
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
    if (action === 'stop' || action === 'recover') {
      if (fs.existsSync(stopVbs)) {
        const child = spawn('wscript.exe', [stopVbs], { cwd: currentWorkDir, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        return { ok: true, message: action === 'recover' ? '紧急恢复：已触发 sing-box.stop.vbs 停止内核并清理 NRPT' : '已调用 sing-box.stop.vbs（含清理 NRPT，如弹出 UAC 请确认）' };
      }
      return { ok: false, message: '未找到 sing-box.stop.vbs，请手动停止内核进程' };
    }
    if (action === 'restart') {
      if (fs.existsSync(stopVbs)) {
        await new Promise((resolve) => {
          const c = spawn('wscript.exe', [stopVbs], { cwd: currentWorkDir, stdio: 'ignore', windowsHide: true });
          c.on('exit', resolve);
          c.on('error', resolve);
        });
        await new Promise((r) => setTimeout(r, 2500));
      }
      return controlService('start');
    }
  }

  return { ok: false, message: `当前平台暂未配置自动 ${action}，请在终端或服务管理器操作。` };
}

// ── Subscription Conversion (sing-box JSON / Clash YAML / Base64 / Share URIs) ──
function decodeB64Loose(s) {
  const clean = String(s || '').trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) return null;
  const padded = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
  return Buffer.from(padded, 'base64').toString('utf8');
}

function parseUserinfoHeader(h) {
  if (!h || !h.trim()) return null;
  const res = {};
  for (const seg of h.split(';')) {
    const [k, v] = seg.split('=');
    if (k && v !== undefined && /^\d+$/.test(v.trim())) {
      res[k.trim().toLowerCase()] = Number(v.trim());
    }
  }
  return Object.keys(res).length ? res : null;
}

function dedupOutboundTags(obs) {
  const seen = new Map();
  for (const ob of obs) {
    const tag = String(ob.tag || 'node');
    const n = (seen.get(tag) || 0) + 1;
    seen.set(tag, n);
    ob.tag = n > 1 ? `${tag} #${n}` : tag;
  }
  return obs;
}

function parseShareURI(line) {
  const t = String(line || '').trim();
  if (!t || t.startsWith('#')) return null;
  const low = t.toLowerCase();
  if (low.startsWith('vmess://')) {
    try {
      const m = JSON.parse(decodeB64Loose(t.slice(8)) || '');
      const server = String(m.add || ''), port = Number(m.port) || 0;
      if (!server || !port) return null;
      const ob = {
        type: 'vmess', tag: String(m.ps || `vmess-${server}`), server, server_port: port,
        uuid: String(m.id || ''), security: String(m.scy || 'auto'), alter_id: Number(m.aid) || 0
      };
      if (String(m.tls || '').toLowerCase() === 'tls') ob.tls = { enabled: true, server_name: String(m.sni || m.host || server) };
      if (m.net === 'ws') ob.transport = { type: 'ws', path: String(m.path || '/'), ...(m.host ? { headers: { Host: String(m.host) } } : {}) };
      return ob;
    } catch { return null; }
  }
  if (low.startsWith('ss://')) {
    try {
      let rest = t.slice(5), tag = '';
      const hi = rest.lastIndexOf('#');
      if (hi >= 0) { tag = decodeURIComponent(rest.slice(hi + 1)); rest = rest.slice(0, hi); }
      const qi = rest.indexOf('?'); if (qi >= 0) rest = rest.slice(0, qi);
      const full = rest.includes('@') ? rest : (decodeB64Loose(rest) || '');
      const at = full.lastIndexOf('@');
      if (at <= 0) return null;
      let ui = full.slice(0, at);
      if (!ui.includes(':')) ui = decodeB64Loose(ui) || '';
      const ci = ui.indexOf(':');
      const u = new URL('http://' + full.slice(at + 1));
      const server = u.hostname.replace(/^\[|\]$/g, ''), port = Number(u.port);
      if (!server || !port || ci <= 0) return null;
      return { type: 'shadowsocks', tag: tag || `ss-${server}`, server, server_port: port, method: ui.slice(0, ci), password: ui.slice(ci + 1) };
    } catch { return null; }
  }
  try {
    const u = new URL(t);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const server = u.hostname.replace(/^\[|\]$/g, '');
    const port = Number(u.port) || 443;
    const tag = decodeURIComponent(u.hash.replace(/^#/, '')) || `${proto}-${server}`;
    const q = u.searchParams;
    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob = {
        type: 'hysteria2', tag, server, server_port: port, password: decodeURIComponent(u.username || ''),
        tls: { enabled: true, server_name: q.get('sni') || server, alpn: ['h3'], insecure: q.get('insecure') === '1' || q.get('insecure') === 'true' }
      };
      if (q.get('obfs')) ob.obfs = { type: q.get('obfs'), password: q.get('obfs-password') || '' };
      return ob;
    }
    if (proto === 'vless') {
      const tls = { enabled: q.get('security') !== 'none', server_name: q.get('sni') || server };
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (q.get('security') === 'reality' || q.get('pbk')) tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      const ob = { type: 'vless', tag, server, server_port: port, uuid: decodeURIComponent(u.username || ''), tls, packet_encoding: 'xudp' };
      if (q.get('flow')) ob.flow = q.get('flow');
      return ob;
    }
    if (proto === 'trojan') {
      return { type: 'trojan', tag, server, server_port: port, password: decodeURIComponent(u.username || ''), tls: { enabled: true, server_name: q.get('sni') || server, insecure: q.get('allowInsecure') === '1' || q.get('insecure') === '1' } };
    }
    if (proto === 'anytls') {
      const tls = { enabled: true, server_name: q.get('sni') || server, insecure: q.get('insecure') === '1' };
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      return { type: 'anytls', tag, server, server_port: port, password: decodeURIComponent(u.username || ''), tls };
    }
    if (proto === 'tuic') {
      return { type: 'tuic', tag, server, server_port: port, uuid: decodeURIComponent(u.username || ''), password: decodeURIComponent(u.password || ''), congestion_control: q.get('congestion_control') || 'bbr', tls: { enabled: true, server_name: q.get('sni') || server, alpn: ['h3'], insecure: q.get('insecure') === '1' } };
    }
  } catch { /* ignore */ }
  return null;
}

function parseClashYAMLProxies(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let inP = false, cur = null;
  const items = [];
  const flush = () => { if (cur && Object.keys(cur).length) items.push(cur); cur = null; };
  for (const rl of lines) {
    const t = rl.trim();
    if (!t || t.startsWith('#')) continue;
    if (!rl.startsWith(' ') && !rl.startsWith('\t') && !rl.startsWith('-')) {
      if (t.startsWith('proxies:')) { inP = true; continue; }
      if (inP) break;
    }
    if (!inP) continue;
    if (t.startsWith('- {') && t.endsWith('}')) {
      flush();
      const it = {};
      for (const seg of t.slice(3, -1).split(',')) {
        const idx = seg.indexOf(':');
        if (idx > 0) it[seg.slice(0, idx).trim()] = seg.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      }
      if (Object.keys(it).length) items.push(it);
      continue;
    }
    let body = t;
    if (body.startsWith('- ')) { flush(); cur = {}; body = body.slice(2).trim(); }
    if (cur) {
      const idx = body.indexOf(':');
      if (idx > 0) {
        const val = body.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (val) cur[body.slice(0, idx).trim()] = val;
      }
    }
  }
  flush();
  const out = [];
  for (const m of items) {
    const typ = String(m.type || '').toLowerCase(), name = m.name, srv = m.server, port = Number(m.port) || 0;
    if (!name || !srv || port <= 0) continue;
    const sni = m.sni || m.servername || srv;
    const ins = String(m['skip-cert-verify'] || '').toLowerCase() === 'true';
    const tlsObj = (en, h3) => {
      const t = { enabled: en, server_name: sni, insecure: ins };
      if (h3) t.alpn = ['h3'];
      if (m['client-fingerprint']) t.utls = { enabled: true, fingerprint: m['client-fingerprint'] };
      return t;
    };
    if (typ === 'ss' || typ === 'shadowsocks') out.push({ type: 'shadowsocks', tag: name, server: srv, server_port: port, method: m.cipher, password: m.password });
    else if (typ === 'trojan') out.push({ type: 'trojan', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, false) });
    else if (typ === 'hysteria2' || typ === 'hy2') {
      const ob = { type: 'hysteria2', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, true) };
      if (m.obfs) ob.obfs = { type: m.obfs, password: m['obfs-password'] || '' };
      out.push(ob);
    } else if (typ === 'vless') {
      const ob = { type: 'vless', tag: name, server: srv, server_port: port, uuid: m.uuid, tls: tlsObj(String(m.tls).toLowerCase() === 'true', false), packet_encoding: 'xudp' };
      if (m.flow) ob.flow = m.flow;
      out.push(ob);
    } else if (typ === 'vmess') {
      const ob = { type: 'vmess', tag: name, server: srv, server_port: port, uuid: m.uuid, security: m.cipher || 'auto', alter_id: Number(m.alterId) || 0 };
      if (String(m.tls).toLowerCase() === 'true') ob.tls = tlsObj(true, false);
      out.push(ob);
    } else if (typ === 'anytls') out.push({ type: 'anytls', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, false) });
    else if (typ === 'tuic') out.push({ type: 'tuic', tag: name, server: srv, server_port: port, uuid: m.uuid, password: m.password, tls: tlsObj(true, true) });
  }
  return out;
}

function convertSubBody(rawText) {
  const tr = String(rawText || '').trim();
  const lines = tr.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#'))) i++;
  const nc = lines.slice(i).join('\n').trim();
  if (nc.startsWith('{')) {
    try { const o = JSON.parse(nc); if (Array.isArray(o?.outbounds) && o.outbounds.length) return { format: 'sing-box-json', obs: o.outbounds }; } catch { /* ignore */ }
  } else if (nc.startsWith('[')) {
    try { const a = JSON.parse(nc); if (Array.isArray(a) && a.length) return { format: 'sing-box-array', obs: a }; } catch { /* ignore */ }
  }
  if (tr.includes('proxies:')) {
    const obs = parseClashYAMLProxies(tr);
    if (obs.length) return { format: 'clash-yaml', obs: dedupOutboundTags(obs) };
  }
  const parseLines = (s) => String(s || '').split(/\r?\n/).map(parseShareURI).filter(Boolean);
  const direct = parseLines(tr);
  if (direct.length) return { format: 'share-links', obs: dedupOutboundTags(direct) };
  const dec = decodeB64Loose(tr);
  if (dec) {
    const b64Obs = parseLines(dec);
    if (b64Obs.length) return { format: 'base64-links', obs: dedupOutboundTags(b64Obs) };
  }
  return { format: 'unknown', obs: [] };
}

const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')])/;
function locateBox4Cgnat(boxRoot) {
  if (!boxRoot) return null;
  for (const fn of ['tproxy.conf', 'box.config']) {
    const fp = path.join(boxRoot, 'scripts', fn);
    if (fs.existsSync(fp)) {
      const txt = fs.readFileSync(fp, 'utf8');
      const mKv = /^\s*BYPASS_IPV4(?:_LIST)?=["']?([^"'\r\n]+)["']?/im.exec(txt);
      const mArr = /^\s*intranet=\(([^)]*)\)/m.exec(txt);
      const v4 = mKv ? mKv[1].trim() : mArr ? mArr[1].trim().replace(/\s+/g, ' ') : '';
      if (v4 || fn === 'tproxy.conf') return { fp, txt, v4 };
    }
  }
  return null;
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
  '.webmanifest': 'application/manifest+json; charset=utf-8',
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
  if (pathname.startsWith('/api/') && req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
    try {
      const oh = new URL(req.headers.origin).hostname.toLowerCase();
      const rh = String(req.headers.host || '').split(':')[0].toLowerCase();
      if (oh !== '127.0.0.1' && oh !== 'localhost' && oh !== '[::1]' && oh !== '::1' && oh !== rh) {
        return sendJson(res, 403, { error: 'Forbidden cross-origin request' });
      }
    } catch {
      return sendJson(res, 403, { error: 'Forbidden cross-origin request' });
    }
  }

  try {
    if (pathname === '/api/env' && req.method === 'GET') {
      const bin = findSingBoxBin(currentWorkDir);
      const [coreVersion, running] = await Promise.all([getCoreVersion(bin), isSingBoxRunning()]);
      return sendJson(res, 200, {
        adapter: 'http',
        backend: 'node-portable',
        version: APP_VERSION,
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

      atomicWrite(full, content);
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

    if (pathname === '/api/sub/fetch' && req.method === 'POST') {
      const body = await readBody(req);
      const u = String(body.url || body.URL || '').trim();
      if (!u.startsWith('http://') && !u.startsWith('https://')) {
        return sendJson(res, 400, { ok: false, error: '订阅链接须以 http:// 或 https:// 开头' });
      }
      const resp = await fetch(u, { headers: { 'User-Agent': 'sing-box/1.15.0 (sb-edit)' }, signal: AbortSignal.timeout(25000) });
      if (!resp.ok) return sendJson(res, 502, { ok: false, error: `订阅服务器返回 HTTP ${resp.status}` });
      const rawText = await resp.text();
      const ui = resp.headers.get('subscription-userinfo') || '';
      const { format, obs } = convertSubBody(rawText);
      if (!obs.length) return sendJson(res, 422, { ok: false, error: '未解析出有效节点（支持 sing-box / Clash YAML / Base64 / 分享链接）' });
      const out = (ui.trim() ? `# ${ui.trim()}\n` : '') + JSON.stringify({ outbounds: obs }, null, 2) + '\n';
      let rel = String(body.savePath || body.SavePath || '').trim();
      const tag = String(body.tag || body.Tag || '').trim();
      if (!rel && tag) rel = `source/${path.basename(tag)}.json`;
      if (rel) {
        const full = resolveSafePath(rel.replace(/^\.\//, ''));
        atomicWrite(full, out);
      }
      return sendJson(res, 200, { ok: true, format, nodeCount: obs.length, meta: parseUserinfoHeader(ui), savedPath: rel, content: out });
    }

    if (pathname.startsWith('/api/profiles')) {
      const pdir = profilesDir();
      if (pathname === '/api/profiles' && req.method === 'GET') {
        if (!fs.existsSync(pdir)) return sendJson(res, 200, { profiles: [] });
        const profiles = fs.readdirSync(pdir)
          .filter((fn) => fn.endsWith('.json') && !fs.statSync(path.join(pdir, fn)).isDirectory())
          .map((fn) => {
            const st = fs.statSync(path.join(pdir, fn));
            return { name: fn.slice(0, -5), bytes: st.size, mtime: Math.trunc(st.mtimeMs) };
          })
          .sort((a, b) => b.mtime - a.mtime);
        return sendJson(res, 200, { profiles });
      }
      const body = await readBody(req);
      if (pathname === '/api/profiles/save' && req.method === 'POST') {
        const nm = cleanProfileName(body.name ?? body.Name);
        if (!nm) return sendJson(res, 400, { error: '方案名称不能为空' });
        atomicWrite(path.join(pdir, `${nm}.json`), String(body.content ?? body.Content ?? ''));
        return sendJson(res, 200, { ok: true, name: nm });
      }
      if (pathname === '/api/profiles/activate' && req.method === 'POST') {
        const nm = cleanProfileName(body.name ?? body.Name);
        const fp = path.join(pdir, `${nm}.json`);
        if (!nm || !fs.existsSync(fp)) return sendJson(res, 404, { error: '方案不存在' });
        const content = fs.readFileSync(fp, 'utf8');
        const chk = await runSingBoxCheck(content);
        if (!chk.ok && !chk.skipped) return sendJson(res, 422, { ok: false, error: '该方案未通过 sing-box check', check: chk });
        const cfgPath = path.join(currentWorkDir, 'config.json');
        if (fs.existsSync(cfgPath)) {
          const bdir = backupDir();
          fs.mkdirSync(bdir, { recursive: true });
          fs.copyFileSync(cfgPath, path.join(bdir, `config.json.pre-profile-${formatTimestamp()}.bak`));
          pruneBackups(bdir, 30);
        }
        atomicWrite(cfgPath, content);
        return sendJson(res, 200, { ok: true, name: nm, content, check: chk });
      }
      if (pathname === '/api/profiles/delete' && req.method === 'POST') {
        const nm = cleanProfileName(body.name ?? body.Name);
        const fp = path.join(pdir, `${nm}.json`);
        if (!nm || !fs.existsSync(fp)) return sendJson(res, 404, { error: '方案不存在' });
        fs.unlinkSync(fp);
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/api/profiles/rename' && req.method === 'POST') {
        const f = cleanProfileName(body.from ?? body.From), t = cleanProfileName(body.to ?? body.To);
        if (!f || !t) return sendJson(res, 400, { error: '名称不能为空' });
        fs.renameSync(path.join(pdir, `${f}.json`), path.join(pdir, `${t}.json`));
        return sendJson(res, 200, { ok: true, name: t });
      }
    }

    if (pathname === '/api/box4/extra' || pathname === '/api/box4/fix-cgnat') {
      const boxRoot = args.boxRoot || (!isWindows() ? path.dirname(currentWorkDir) : '');
      const loc = locateBox4Cgnat(boxRoot);
      if (!loc) return sendJson(res, 200, { available: false });
      const hasIssue = CGNAT8_RE.test(loc.v4);
      const baseName = path.basename(loc.fp);
      if (pathname === '/api/box4/fix-cgnat' && req.method === 'POST') {
        if (!hasIssue) return sendJson(res, 200, { ok: true, message: `${baseName} 已放行 Tailscale 网段，无需修改` });
        fs.writeFileSync(`${loc.fp}.bak`, loc.txt, 'utf8');
        const next = loc.txt.replace(CGNAT8_RE, '$1100.0.0.0/10 100.128.0.0/9$2');
        atomicWrite(loc.fp, next);
        return sendJson(res, 200, { ok: true, message: `已修复 ${baseName}（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）` });
      }
      return sendJson(res, 200, {
        available: true, tproxyConf: loc.fp, hasTailscaleCgnatIssue: hasIssue,
        bypassIpv4: loc.v4, blockQuic: /^\s*BLOCK_QUIC=["']?1["']?/m.test(loc.txt), perfMode: /^\s*PERFORMANCE_MODE=["']?1["']?/m.test(loc.txt)
      });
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
