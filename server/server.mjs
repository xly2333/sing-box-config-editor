import net from 'node:net';
import tls from 'node:tls';
import https from 'node:https';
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
const APP_VERSION = 'v1.7.0';

function parseArgs(argv) {
  const out = { port: 9099, host: '127.0.0.1', dir: process.env.SINGBOX_DIR || '', boxRoot: process.env.BOX4_ROOT || process.env.BOX_ROOT || '' };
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
    } catch { /* ignore */ }
  }
  return args.dir ? path.resolve(args.dir) : process.cwd();
}

let currentWorkDir = detectDefaultWorkDir();

function isWindows() {
  return process.platform === 'win32';
}

function isCandidateConfigName(name) {
  if (!name || name.startsWith('.')) return false;
  const low = name.toLowerCase();
  if (low.endsWith('.tmp.json') || low.includes('.bak-')) return false;
  if (['package.json', 'package-lock.json', 'tsconfig.json'].includes(low)) return false;
  return low.endsWith('.json') || low.endsWith('.jsonc') || low.startsWith('config.json');
}

function listWorkspaceConfigFiles(workDir) {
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

function parseShellKV(content) {
  const out = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('[')) continue;
    line = line.replace(/^export\s+/, '').trim();
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    } else {
      const hi = v.indexOf('#');
      if (hi >= 0) v = v.slice(0, hi).trim();
    }
    out[k] = v;
  }
  return out;
}

function replaceShellKVLine(txt, key, val) {
  const formatted = typeof val === 'boolean' ? (val ? '1' : '0') : typeof val === 'number' ? String(val) : `"${String(val).replace(/"/g, '\\"')}"`;
  const re = new RegExp(`^(\\s*${key}\\s*=).*$`, 'm');
  if (re.test(txt)) return txt.replace(re, `$1${formatted}`);
  return txt.replace(/\s*$/, '') + `\n${key}=${formatted}\n`;
}

function resolveBoxRoot(workDir) {
  const cands = [args.boxRoot, !isWindows() ? path.dirname(workDir) : '', !isWindows() ? '/data/adb/box' : ''].filter(Boolean);
  for (const b of cands) {
    for (const probe of ['scripts/box.service', 'settings.ini', 'scripts/box.config', 'scripts/tproxy.conf']) {
      if (fs.existsSync(path.join(b, probe))) return b;
    }
  }
  return args.boxRoot || (!isWindows() ? path.dirname(workDir) : '');
}

function detectBox4Info(workDir) {
  if (isWindows() && !args.boxRoot) return null;
  const br = resolveBoxRoot(workDir);
  if (!br) return null;
  const m = {};
  let variant = 'box4magisk', cfgFile = '';
  for (const p of [
    { fp: path.join(br, 'scripts', 'tproxy.conf'), vr: 'box4magisk' },
    { fp: path.join(br, 'scripts', 'box.config'), vr: 'box4magisk' },
    { fp: path.join(br, 'settings.ini'), vr: 'bfr' }
  ]) {
    if (fs.existsSync(p.fp)) {
      if (!cfgFile) { cfgFile = p.fp; variant = p.vr; }
      for (const [k, val] of Object.entries(parseShellKV(fs.readFileSync(p.fp, 'utf8')))) {
        if (!(k in m)) m[k] = val;
      }
    }
  }
  if (!cfgFile) return null;
  const rawMode = m.PROXY_MODE !== undefined && m.PROXY_MODE !== '' ? Number(m.PROXY_MODE) : null;
  const method = m.proxy_method
    ? m.proxy_method.toUpperCase()
    : rawMode === 2 ? 'REDIRECT' : rawMode === 3 ? 'CORE' : 'TPROXY';
  const tp = Number(m.tproxy_port || m.PROXY_TCP_PORT) || null;
  const rp = Number(m.redir_port || m.REDIR_PORT) || null;
  const iv6 = m.PROXY_IPV6 !== undefined ? m.PROXY_IPV6 === '1' : m.ipv6 !== undefined ? (m.ipv6 === 'true' || m.ipv6 === '1') : null;
  return {
    variant,
    configFile: cfgFile,
    binName: m.bin_name || m.BIN_NAME || 'sing-box',
    proxyMode: (m.proxy_mode || m.APP_PROXY_MODE || 'blacklist').toLowerCase(),
    proxyMethod: method,
    rawProxyModeNum: rawMode,
    tproxyPort: tp,
    redirPort: rp,
    tunDevice: m.tun_device || 'tun0',
    ipv6: iv6,
    raw: m
  };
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

function normalizeLF(text) {
  return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function atomicWrite(targetPath, content) {
  const clean = normalizeLF(content);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  let mode = 0o644, uid = null, gid = null;
  try {
    if (fs.existsSync(targetPath)) {
      const st = fs.statSync(targetPath);
      mode = st.mode;
      uid = st.uid;
      gid = st.gid;
    }
  } catch { /* ignore */ }
  const tmp = `${targetPath}.write.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, clean, { encoding: 'utf8', mode });
  if (!isWindows() && uid !== null && gid !== null) {
    try { fs.chownSync(tmp, uid, gid); } catch { /* ignore */ }
  }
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
  } catch { /* ignore */ }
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
      const { stdout } = await execFileAsync('tasklist.exe', ['/FI', 'IMAGENAME eq sing-box.exe', '/NH'], { timeout: 5000, windowsHide: true });
      return /sing-box\.exe/i.test(stdout);
    }
    const { stdout } = await execFileAsync('pgrep', ['-x', 'sing-box'], { timeout: 5000 });
    return Boolean(stdout.trim());
  } catch {
    return false;
  }
}

async function controlService(rawAction, configFile = 'config.json') {
  const action = rawAction === 'emergency-recover' ? 'recover' : rawAction;
  const startVbs = path.join(currentWorkDir, 'sing-box.start.vbs');
  const stopVbs = path.join(currentWorkDir, 'sing-box.stop.vbs');
  const bin = findSingBoxBin(currentWorkDir);
  const targetRel = String(configFile || 'config.json').trim() || 'config.json';
  let targetFull = path.join(currentWorkDir, 'config.json');
  try { targetFull = resolveSafePath(targetRel); } catch { /* fallback */ }

  if (action === 'status') {
    const running = await isSingBoxRunning();
    return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
  }

  if ((action === 'start' || action === 'restart') && fs.existsSync(targetFull)) {
    const chk = await runSingBoxCheck(fs.readFileSync(targetFull, 'utf8'));
    if (!chk.ok && !chk.skipped) {
      return { ok: false, message: `sing-box check 未通过，已中止：\n${chk.output}` };
    }
  }

  if (isWindows()) {
    if (action === 'start') {
      if (fs.existsSync(startVbs) && targetRel === 'config.json') {
        const child = spawn('wscript.exe', [startVbs], { cwd: currentWorkDir, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        return { ok: true, message: '已调用 sing-box.start.vbs（含 NRPT 防泄漏规则）启动' };
      }
      if (!bin) return { ok: false, message: '未找到 sing-box.exe' };
      const child = spawn(bin, ['run', '-D', currentWorkDir, '-c', targetFull], {
        cwd: currentWorkDir, detached: true, stdio: 'ignore', windowsHide: true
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
      return controlService('start', targetRel);
    }
  }

  const boxRoot = resolveBoxRoot(currentWorkDir);
  const svcScript = boxRoot ? path.join(boxRoot, 'scripts', 'box.service') : '';
  if (!isWindows() && svcScript && fs.existsSync(svcScript)) {
    const shBin = fs.existsSync('/system/bin/sh') ? '/system/bin/sh' : 'sh';
    const tpScript = path.join(boxRoot, 'scripts', 'box.tproxy');
    const iptScript = path.join(boxRoot, 'scripts', 'box.iptables');
    const runSh = async (script, arg) => {
      try {
        const { stdout, stderr } = await execFileAsync(shBin, [script, arg], { cwd: path.dirname(script), timeout: 30000 });
        return [stdout, stderr].filter(Boolean).join('\n').trim();
      } catch (e) {
        return [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim();
      }
    };
    const logs = [];
    if (action === 'start') {
      logs.push(await runSh(svcScript, 'start'));
      if (fs.existsSync(tpScript)) logs.push(await runSh(tpScript, 'start'));
      else if (fs.existsSync(iptScript)) logs.push(await runSh(iptScript, 'enable'));
    } else if (action === 'stop' || action === 'recover') {
      if (fs.existsSync(tpScript)) logs.push(await runSh(tpScript, 'stop'));
      if (fs.existsSync(iptScript)) logs.push(await runSh(iptScript, 'disable'));
      logs.push(await runSh(svcScript, 'stop'));
    } else if (action === 'restart') {
      if (fs.existsSync(tpScript)) logs.push(await runSh(tpScript, 'stop'));
      else if (fs.existsSync(iptScript)) logs.push(await runSh(iptScript, 'disable'));
      logs.push(await runSh(svcScript, 'stop'));
      await new Promise((r) => setTimeout(r, 1000));
      logs.push(await runSh(svcScript, 'start'));
      if (fs.existsSync(tpScript)) logs.push(await runSh(tpScript, 'start'));
      else if (fs.existsSync(iptScript)) logs.push(await runSh(iptScript, 'enable'));
    }
    const running = await isSingBoxRunning();
    return { ok: true, running, message: logs.filter(Boolean).join('\n') || `box4 ${action} 完成` };
  }
  return { ok: false, message: `当前平台暂未配置自动 ${action}，请在终端或服务管理器操作。` };
}

// ── Multi-Format Subscription Conversion (sing-box / Xray / Clash YAML / Base64 / Share URIs) ──
const PROXY_TYPES = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'shadowsocksr',
  'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard',
  'ssh', 'socks', 'http', 'shadowtls', 'tor', 'naive'
]);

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

function normalizePortSpec(spec) {
  if (!spec || !String(spec).trim()) return undefined;
  const out = [];
  for (const part of String(spec).split(/[,;]+/)) {
    const p = part.trim().replace('-', ':');
    if (/^\d+(:\d+)?$/.test(p)) out.push(p);
  }
  return out.length ? out : undefined;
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
      if (String(m.tls || '').toLowerCase() === 'tls') {
        ob.tls = { enabled: true, server_name: String(m.sni || m.host || server) };
        if (m.fp) ob.tls.utls = { enabled: true, fingerprint: String(m.fp) };
      }
      const net = String(m.net || '').toLowerCase();
      if (net === 'ws') ob.transport = { type: 'ws', path: String(m.path || '/'), ...(m.host ? { headers: { Host: String(m.host) } } : {}) };
      else if (net === 'grpc') ob.transport = { type: 'grpc', service_name: String(m.path || m.serviceName || '') };
      else if (net === 'httpupgrade') ob.transport = { type: 'httpupgrade', path: String(m.path || '/'), ...(m.host ? { headers: { Host: String(m.host) } } : {}) };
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
    const defPort = proto === 'ssh' ? 22 : proto === 'http' ? 80 : proto.startsWith('socks') ? 1080 : 443;
    const port = Number(u.port) || defPort;
    const tag = decodeURIComponent(u.hash.replace(/^#/, '')) || `${proto}-${server}`;
    const q = u.searchParams;
    const sni = q.get('sni') || q.get('peer') || server;
    const insec = q.get('insecure') === '1' || q.get('insecure') === 'true' || q.get('allowInsecure') === '1';
    const addTr = (ob) => {
      const tr = (q.get('type') || q.get('net') || '').toLowerCase();
      if (tr === 'ws' || tr === 'httpupgrade') {
        ob.transport = { type: tr, path: q.get('path') || '/', ...(q.get('host') ? { headers: { Host: q.get('host') } } : {}) };
      } else if (tr === 'grpc') {
        ob.transport = { type: 'grpc', service_name: q.get('serviceName') || q.get('service_name') || '' };
      }
    };
    if (proto === 'hysteria2' || proto === 'hy2') {
      const ob = {
        type: 'hysteria2', tag, server, server_port: port, password: decodeURIComponent(u.username || q.get('auth') || ''),
        tls: { enabled: true, server_name: sni, alpn: ['h3'], insecure: insec }
      };
      const hop = normalizePortSpec(q.get('mport') || q.get('ports'));
      if (hop) ob.server_ports = hop;
      if (q.get('obfs') && q.get('obfs') !== 'none') ob.obfs = { type: q.get('obfs'), password: q.get('obfs-password') || '' };
      return ob;
    }
    if (proto === 'vless') {
      const sec = (q.get('security') || 'tls').toLowerCase();
      const tls = { enabled: sec !== 'none', server_name: sni };
      if (insec) tls.insecure = true;
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (sec === 'reality' || q.get('pbk')) { tls.enabled = true; tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' }; }
      const ob = { type: 'vless', tag, server, server_port: port, uuid: decodeURIComponent(u.username || ''), packet_encoding: 'xudp' };
      if (tls.enabled) ob.tls = tls;
      if (q.get('flow')) ob.flow = q.get('flow');
      addTr(ob);
      return ob;
    }
    if (proto === 'trojan') {
      const tls = { enabled: true, server_name: sni, insecure: insec };
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      if (q.get('security') === 'reality' || q.get('pbk')) tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
      const ob = { type: 'trojan', tag, server, server_port: port, password: decodeURIComponent(u.username || ''), tls };
      addTr(ob);
      return ob;
    }
    if (proto === 'anytls') {
      const tls = { enabled: true, server_name: sni, insecure: insec };
      if (q.get('fp')) tls.utls = { enabled: true, fingerprint: q.get('fp') };
      return { type: 'anytls', tag, server, server_port: port, password: decodeURIComponent(u.username || ''), tls };
    }
    if (proto === 'tuic') {
      return { type: 'tuic', tag, server, server_port: port, uuid: decodeURIComponent(u.username || ''), password: decodeURIComponent(u.password || q.get('password') || ''), congestion_control: q.get('congestion_control') || 'bbr', tls: { enabled: true, server_name: sni, alpn: ['h3'], insecure: insec } };
    }
    if (proto === 'socks' || proto === 'socks5' || proto === 'socks5h') {
      const ob = { type: 'socks', tag, server, server_port: port, version: '5' };
      if (u.username) ob.username = decodeURIComponent(u.username);
      if (u.password) ob.password = decodeURIComponent(u.password);
      return ob;
    }
  } catch { /* ignore */ }
  return null;
}

function splitInlineYamlMap(body) {
  const out = {};
  let depth = 0, quote = '', start = 0;
  const push = (seg) => {
    const idx = seg.indexOf(':');
    if (idx <= 0) return;
    const k = seg.slice(0, idx).trim();
    const v = seg.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (k) out[k] = v;
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) { if (ch === quote && body[i - 1] !== '\\') quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) { push(body.slice(start, i)); start = i + 1; }
  }
  push(body.slice(start));
  return out;
}

function parseClashYAMLProxies(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let inP = false, cur = null, subSection = '';
  const items = [];
  const flush = () => { if (cur && Object.keys(cur).length) items.push(cur); cur = null; subSection = ''; };
  for (const rl of lines) {
    const t = rl.trim();
    if (!t || t.startsWith('#')) continue;
    const indent = rl.length - rl.trimStart().length;
    if (indent === 0 && !t.startsWith('-')) {
      if (t.startsWith('proxies:')) { inP = true; continue; }
      if (inP) break;
    }
    if (!inP) continue;
    if (t.startsWith('- {') && t.endsWith('}')) {
      flush();
      const it = splitInlineYamlMap(t.slice(3, -1));
      if (Object.keys(it).length) items.push(it);
      continue;
    }
    let body = t, effIndent = indent;
    if (body.startsWith('- ')) { flush(); cur = {}; body = body.slice(2).trim(); effIndent = 2; }
    if (cur) {
      const idx = body.indexOf(':');
      if (idx > 0) {
        const k = body.slice(0, idx).trim();
        const rawV = body.slice(idx + 1).trim();
        if (rawV.startsWith('{') && rawV.endsWith('}')) {
          const prefix = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
          for (const [nk, nv] of Object.entries(splitInlineYamlMap(rawV.slice(1, -1)))) cur[`${prefix}.${nk}`] = nv;
          continue;
        }
        const v = rawV.replace(/^["']|["']$/g, '');
        if (!v) {
          if (['ws-opts', 'grpc-opts', 'reality-opts', 'httpupgrade-opts', 'h2-opts', 'http-opts', 'plugin-opts', 'headers'].includes(k)) {
            subSection = k === 'headers' && subSection === 'ws-opts' ? 'ws-headers' : k;
          }
          continue;
        }
        if (effIndent <= 4 && subSection && !['path', 'Host', 'host', 'grpc-service-name', 'public-key', 'short-id', 'mode', 'max-early-data', 'early-data-header-name'].includes(k)) {
          subSection = '';
        }
        cur[subSection ? `${subSection}.${k}` : k] = v;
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
      if (m['reality-opts.public-key']) {
        t.enabled = true;
        t.reality = { enabled: true, public_key: m['reality-opts.public-key'], short_id: m['reality-opts.short-id'] || '' };
      }
      return t;
    };
    const applyTr = (ob) => {
      const net = String(m.network || '').toLowerCase();
      if (net === 'ws') {
        const tr = { type: 'ws', path: m['ws-opts.path'] || m['ws-path'] || '/' };
        const h = m['ws-headers.Host'] || m['ws-headers.host'] || m['ws-opts.Host'] || m.servername || '';
        if (h) tr.headers = { Host: h };
        ob.transport = tr;
      } else if (net === 'grpc') {
        ob.transport = { type: 'grpc', service_name: m['grpc-opts.grpc-service-name'] || m['grpc-service-name'] || '' };
      } else if (net === 'httpupgrade') {
        const tr = { type: 'httpupgrade', path: m['httpupgrade-opts.path'] || m['ws-opts.path'] || '/' };
        const h = m['httpupgrade-opts.host'] || m['ws-headers.Host'] || '';
        if (h) tr.headers = { Host: h };
        ob.transport = tr;
      }
    };
    if (typ === 'ss' || typ === 'shadowsocks') out.push({ type: 'shadowsocks', tag: name, server: srv, server_port: port, method: m.cipher || 'aes-256-gcm', password: m.password });
    else if (typ === 'trojan') { const ob = { type: 'trojan', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, false) }; applyTr(ob); out.push(ob); }
    else if (typ === 'hysteria2' || typ === 'hy2') {
      const ob = { type: 'hysteria2', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, true) };
      if (m.obfs && m.obfs !== 'none') ob.obfs = { type: m.obfs, password: m['obfs-password'] || '' };
      const hop = normalizePortSpec(m.ports || m.mport);
      if (hop) ob.server_ports = hop;
      out.push(ob);
    } else if (typ === 'vless') {
      const tlsEn = String(m.tls).toLowerCase() === 'true' || Boolean(m['reality-opts.public-key']);
      const ob = { type: 'vless', tag: name, server: srv, server_port: port, uuid: m.uuid, packet_encoding: 'xudp' };
      if (tlsEn) ob.tls = tlsObj(true, false);
      if (m.flow) ob.flow = m.flow;
      applyTr(ob);
      out.push(ob);
    } else if (typ === 'vmess') {
      const ob = { type: 'vmess', tag: name, server: srv, server_port: port, uuid: m.uuid, security: m.cipher || 'auto', alter_id: Number(m.alterId) || 0 };
      if (String(m.tls).toLowerCase() === 'true') ob.tls = tlsObj(true, false);
      applyTr(ob);
      out.push(ob);
    } else if (typ === 'anytls') out.push({ type: 'anytls', tag: name, server: srv, server_port: port, password: m.password, tls: tlsObj(true, false) });
    else if (typ === 'tuic') out.push({ type: 'tuic', tag: name, server: srv, server_port: port, uuid: m.uuid, password: m.password, tls: tlsObj(true, true) });
  }
  return out;
}

function parseXrayJSON(obj) {
  if (!Array.isArray(obj?.outbounds) || !obj.outbounds.some((o) => typeof o?.protocol === 'string')) return [];
  const out = [];
  for (const item of obj.outbounds) {
    const proto = String(item?.protocol || '').toLowerCase();
    if (!proto || ['freedom', 'blackhole', 'dns', 'loopback'].includes(proto)) continue;
    const tag = String(item.tag || proto);
    const st = item.streamSettings || {};
    const sec = String(st.security || 'none').toLowerCase();
    const buildTls = (defHost) => {
      if (sec === 'none') return undefined;
      const src = sec === 'reality' ? st.realitySettings : sec === 'xtls' ? st.xtlsSettings : st.tlsSettings;
      const t = { enabled: true, server_name: String(src?.serverName || defHost), insecure: Boolean(src?.allowInsecure) };
      if (src?.fingerprint) t.utls = { enabled: true, fingerprint: String(src.fingerprint) };
      if (sec === 'reality') t.reality = { enabled: true, public_key: String(src?.publicKey || ''), short_id: String(src?.shortId || '') };
      return t;
    };
    if (proto === 'vless' || proto === 'vmess') {
      const vn = item.settings?.vnext?.[0];
      if (!vn?.address || !vn?.port) continue;
      const usr = vn.users?.[0] || {};
      const ob = { type: proto, tag, server: String(vn.address), server_port: Number(vn.port), uuid: String(usr.id || '') };
      if (proto === 'vless') { ob.packet_encoding = 'xudp'; if (usr.flow && !String(usr.flow).includes('splice')) ob.flow = String(usr.flow); }
      else { ob.security = String(usr.security || 'auto'); ob.alter_id = Number(usr.alterId) || 0; }
      const tls = buildTls(String(vn.address));
      if (tls) ob.tls = tls;
      out.push(ob);
    }
  }
  return out;
}

function detectLocalInboundProxy(workDir) {
  try {
    const raw = fs.readFileSync(path.join(workDir, 'config.json'), 'utf8');
    const re = /"type"\s*:\s*"(mixed|http)"[^}]*?"listen_port"\s*:\s*(\d+)/gs;
    let m;
    while ((m = re.exec(raw)) !== null) {
      return `http://127.0.0.1:${m[2]}`;
    }
  } catch { /* ignore */ }
  return '';
}

function fetchViaHttpProxy(targetUrl, proxyUrl, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const tu = new URL(targetUrl);
    const pu = new URL(proxyUrl);
    const proxyPort = Number(pu.port) || 8080;
    const proxyHost = pu.hostname || '127.0.0.1';

    if (tu.protocol === 'http:') {
      const req = http.request({
        host: proxyHost,
        port: proxyPort,
        method: 'GET',
        path: targetUrl,
        headers: { Host: tu.host, 'User-Agent': 'sing-box/1.15.0 (sb-edit)' },
        timeout: timeoutMs
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode || 502, headers: resp.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('timeout', () => { req.destroy(new Error('Proxy request timeout')); });
      req.on('error', reject);
      req.end();
      return;
    }

    const connectReq = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: `${tu.hostname}:${tu.port || 443}`,
      timeout: timeoutMs
    });
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT HTTP ${res.statusCode}`));
        return;
      }
      const tlsSock = tls.connect({ socket, servername: tu.hostname });
      const req = https.request({
        hostname: tu.hostname,
        port: tu.port || 443,
        path: tu.pathname + tu.search,
        method: 'GET',
        headers: { Host: tu.host, 'User-Agent': 'sing-box/1.15.0 (sb-edit)' },
        createConnection: () => tlsSock,
        timeout: timeoutMs
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode || 502, headers: resp.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('timeout', () => { req.destroy(new Error('HTTPS proxy timeout')); });
      req.on('error', reject);
      req.end();
    });
    connectReq.on('timeout', () => { connectReq.destroy(new Error('Proxy CONNECT timeout')); });
    connectReq.on('error', reject);
    connectReq.end();
  });
}

async function fetchSubWithFallback(targetUrl, rawProxyUrl) {
  let ps = String(rawProxyUrl || '').trim();
  const autoProxy = detectLocalInboundProxy(currentWorkDir);
  if (ps.toLowerCase() === 'auto') ps = autoProxy;

  if (ps && ps.startsWith('http://')) {
    return fetchViaHttpProxy(targetUrl, ps, 25000);
  }
  try {
    const resp = await fetch(targetUrl, { headers: { 'User-Agent': 'sing-box/1.15.0 (sb-edit)' }, signal: AbortSignal.timeout(25000) });
    return { status: resp.status, headers: { 'subscription-userinfo': resp.headers.get('subscription-userinfo') || '' }, text: await resp.text() };
  } catch (err) {
    if (!ps && autoProxy && (await isSingBoxRunning())) {
      return fetchViaHttpProxy(targetUrl, autoProxy, 25000);
    }
    throw err;
  }
}

function convertSubBody(rawText) {
  const tr = String(rawText || '').trim();
  const lines = tr.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#'))) i++;
  const nc = lines.slice(i).join('\n').trim();
  if (nc.startsWith('{')) {
    try {
      const o = JSON.parse(nc);
      if (Array.isArray(o?.servers)) {
        const sip = o.servers.filter((x) => x?.server && Number(x?.server_port) > 0 && x?.method).map((x) => ({
          type: 'shadowsocks', tag: String(x.remarks || `ss-${x.server}`), server: String(x.server),
          server_port: Number(x.server_port), method: String(x.method), password: String(x.password || ''),
          ...(x.plugin ? { plugin: x.plugin === 'simple-obfs' ? 'obfs-local' : String(x.plugin), ...(x.plugin_opts ? { plugin_opts: String(x.plugin_opts) } : {}) } : {})
        }));
        if (sip.length) return { format: 'sip008-json', obs: dedupOutboundTags(sip) };
      }
      const xr = parseXrayJSON(o);
      if (xr.length) return { format: 'xray-json', obs: dedupOutboundTags(xr) };
      if (Array.isArray(o?.outbounds)) {
        const nodes = o.outbounds.filter((x) => PROXY_TYPES.has(String(x?.type || '').toLowerCase()));
        if (nodes.length) return { format: 'sing-box-json', obs: dedupOutboundTags(nodes) };
      }
    } catch { /* ignore */ }
  } else if (nc.startsWith('[')) {
    try {
      const a = JSON.parse(nc);
      if (Array.isArray(a)) {
        const nodes = a.filter((x) => PROXY_TYPES.has(String(x?.type || '').toLowerCase()));
        if (nodes.length) return { format: 'sing-box-array', obs: dedupOutboundTags(nodes) };
      }
    } catch { /* ignore */ }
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
    if (dec.includes('proxies:')) {
      const cy = parseClashYAMLProxies(dec);
      if (cy.length) return { format: 'base64-clash-yaml', obs: dedupOutboundTags(cy) };
    }
    const b64Obs = parseLines(dec);
    if (b64Obs.length) return { format: 'base64-links', obs: dedupOutboundTags(b64Obs) };
  }
  return { format: 'unknown', obs: [] };
}

const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')])/;
const ALLOWED_BOX4_KEYS = new Set(['PROXY_MODE', 'PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC', 'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE', 'APP_PROXY_MODE', 'BYPASS_APPS_LIST', 'PROXY_APPS_LIST']);

function locateBox4Cgnat(boxRoot) {
  if (!boxRoot) return null;
  for (const fn of ['tproxy.conf', 'box.config']) {
    const fp = path.join(boxRoot, 'scripts', fn);
    if (fs.existsSync(fp)) {
      const txt = fs.readFileSync(fp, 'utf8').replace(/\r\n/g, '\n');
      const kv = parseShellKV(txt);
      const mArr = /^\s*intranet=\(([^)]*)\)/m.exec(txt);
      const v4 = kv.BYPASS_IPv4_LIST || kv.BYPASS_IPV4 || (mArr ? mArr[1].trim().replace(/\s+/g, ' ') : '');
      if (v4 || fn === 'tproxy.conf') return { fp, txt, kv, v4 };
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
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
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
  let decoded = '/';
  try {
    decoded = decodeURIComponent(pathname || '/');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (decoded.includes('\0') || /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(decoded)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const distRoot = path.resolve(DIST_DIR);
  const rel = (decoded === '/' ? '/index.html' : decoded).replace(/^[/\\]+/, '');
  let filePath = path.resolve(distRoot, rel);
  if (filePath !== distRoot && !filePath.startsWith(distRoot + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distRoot, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Web UI not built yet. Run: npm run build');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const isAsset = filePath.startsWith(path.join(distRoot, 'assets') + path.sep);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  });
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
      const b4 = detectBox4Info(currentWorkDir);
      const [coreVersion, running] = await Promise.all([getCoreVersion(bin), isSingBoxRunning()]);
      return sendJson(res, 200, {
        adapter: 'http',
        backend: 'node-portable',
        version: APP_VERSION,
        platform: b4 ? 'android' : (isWindows() ? 'windows' : process.platform),
        workDir: currentWorkDir,
        configFiles: listWorkspaceConfigFiles(currentWorkDir),
        binPath: bin,
        coreVersion,
        running,
        hasStartVbs: fs.existsSync(path.join(currentWorkDir, 'sing-box.start.vbs')),
        hasStopVbs: fs.existsSync(path.join(currentWorkDir, 'sing-box.stop.vbs')),
        box4: b4
      });
    }

    if (pathname === '/api/env/workdir' && req.method === 'POST') {
      const body = await readBody(req);
      let nextDir = path.resolve(String(body.workDir || '').trim());
      if (!nextDir || !fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) {
        return sendJson(res, 400, { error: `目录不存在: ${nextDir}` });
      }
      if (!fs.existsSync(path.join(nextDir, 'config.json')) && fs.existsSync(path.join(nextDir, 'sing-box', 'config.json'))) {
        nextDir = path.join(nextDir, 'sing-box');
      }
      currentWorkDir = nextDir;
      return sendJson(res, 200, { ok: true, workDir: currentWorkDir });
    }

    if (pathname === '/api/fs/configs' && req.method === 'GET') {
      return sendJson(res, 200, { files: listWorkspaceConfigFiles(currentWorkDir) });
    }

    if (pathname === '/api/fs/list' && req.method === 'GET') {
      const rel = url.searchParams.get('rel') || '.';
      const target = rel === '.' ? currentWorkDir : resolveSafePath(rel);
      if (!fs.existsSync(target)) return sendJson(res, 200, { entries: [] });
      const entries = fs.readdirSync(target, { withFileTypes: true }).map((d) => {
        const p = path.join(target, d.name);
        let bytes = 0, mtime = 0;
        try { const s = fs.statSync(p); bytes = s.size; mtime = s.mtimeMs; } catch { /* ignore */ }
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
      const relClean = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      const isDataSubdir = relClean.startsWith('source/') || relClean.startsWith('ruleset/');

      let checkResult = null;
      if (doCheck && !isDataSubdir) {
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
      const result = await controlService(String(body.action || 'status'), String(body.configFile || 'config.json'));
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/sub/fetch' && req.method === 'POST') {
      const body = await readBody(req);
      const u = String(body.url || body.URL || '').trim();
      if (!u.startsWith('http://') && !u.startsWith('https://')) {
        return sendJson(res, 400, { ok: false, error: '订阅链接须以 http:// 或 https:// 开头' });
      }
      let subResp;
      try {
        subResp = await fetchSubWithFallback(u, body.proxyUrl || body.ProxyURL || '');
      } catch (e) {
        return sendJson(res, 502, { ok: false, error: `拉取失败: ${e?.message || e}` });
      }
      if (subResp.status < 200 || subResp.status >= 300) {
        return sendJson(res, 502, { ok: false, error: `订阅服务器返回 HTTP ${subResp.status}` });
      }
      const rawText = subResp.text;
      const ui = String(subResp.headers['subscription-userinfo'] || '');
      const { format, obs } = convertSubBody(rawText);
      if (!obs.length) return sendJson(res, 422, { ok: false, error: '未解析出有效节点（支持 sing-box / Xray / Clash YAML / Base64 / 分享链接）' });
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
        const targetRel = String(body.targetConfig || 'config.json').trim() || 'config.json';
        const fp = path.join(pdir, `${nm}.json`);
        if (!nm || !fs.existsSync(fp)) return sendJson(res, 404, { error: '方案不存在' });
        const cfgPath = resolveSafePath(targetRel);
        const content = fs.readFileSync(fp, 'utf8');
        const chk = await runSingBoxCheck(content);
        if (!chk.ok && !chk.skipped) return sendJson(res, 422, { ok: false, error: '该方案未通过 sing-box check', check: chk });
        if (fs.existsSync(cfgPath)) {
          const bdir = backupDir();
          fs.mkdirSync(bdir, { recursive: true });
          fs.copyFileSync(cfgPath, path.join(bdir, `${targetRel.replace(/[\\/]/g, '_')}.pre-profile-${formatTimestamp()}.bak`));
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

    if (pathname === '/api/box4/extra' || pathname === '/api/box4/fix-cgnat' || pathname === '/api/box4/update') {
      const boxRoot = resolveBoxRoot(currentWorkDir);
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
      if (pathname === '/api/box4/update' && req.method === 'POST') {
        const patch = await readBody(req);
        if (!isWindows() && patch.PROXY_MODE !== undefined && String(patch.PROXY_MODE) === '3' && loc.kv.PROXY_MODE !== '3') {
          const tpScript = path.join(boxRoot, 'scripts', 'box.tproxy');
          if (fs.existsSync(tpScript)) {
            await execFileAsync('sh', [tpScript, 'stop'], { timeout: 15000 }).catch(() => {});
          }
        }
        fs.writeFileSync(`${loc.fp}.bak`, loc.txt, 'utf8');
        let next = loc.txt;
        for (const [k, val] of Object.entries(patch || {})) {
          if (ALLOWED_BOX4_KEYS.has(k)) next = replaceShellKVLine(next, k, val);
        }
        atomicWrite(loc.fp, next);
        return sendJson(res, 200, { ok: true, message: `已更新 ${baseName} 设置` });
      }
      return sendJson(res, 200, {
        available: true,
        tproxyConf: loc.fp,
        hasTailscaleCgnatIssue: hasIssue,
        bypassIpv4: loc.v4,
        blockQuic: loc.kv.BLOCK_QUIC === '1',
        perfMode: loc.kv.PERFORMANCE_MODE === '1',
        proxyMode: Number(loc.kv.PROXY_MODE) || 0,
        proxyIpv6: Number(loc.kv.PROXY_IPV6) || 0,
        appProxyEnable: loc.kv.APP_PROXY_ENABLE === '1',
        appProxyMode: loc.kv.APP_PROXY_MODE || 'blacklist',
        bypassAppsList: loc.kv.BYPASS_APPS_LIST || '',
        proxyAppsList: loc.kv.PROXY_APPS_LIST || ''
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
      if (fs.existsSync(path.join(currentWorkDir, 'sing-box.log'))) available.push('sing-box.log');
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
  console.log(`[sing-box-edit ${APP_VERSION}] HTTP listening at http://${args.host}:${args.port}`);
  console.log(`[sing-box-edit] Working directory: ${currentWorkDir}`);
});
