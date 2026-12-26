import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { decodeText, parseConfig, httpError, isWindows, normalizeLF, pathKey, readBytes, resolveSafeFilePath } from './fs-utils.mjs';
import { windowsProcess, recoverDns } from './windows-service.mjs';
import { detectBox4Info, resolveBoxRoot } from './box4.mjs';

const execFileAsync = promisify(execFile);

export function findSingBoxBin(workDir, explicitBoxRoot) {
  const exe = isWindows() ? 'sing-box.exe' : 'sing-box';
  const b4 = detectBox4Info(workDir, explicitBoxRoot);
  const br = resolveBoxRoot(workDir, explicitBoxRoot);
  const cands = [];
  if (b4?.binName && /^[\w.-]+$/.test(b4.binName)) {
    const bn = isWindows() && !b4.binName.toLowerCase().endsWith('.exe') ? `${b4.binName}.exe` : b4.binName;
    if (br) cands.push(path.join(br, 'bin', bn));
    cands.push(path.join(workDir, bn));
  }
  cands.push(path.join(workDir, exe), path.join(path.dirname(workDir), 'bin', exe));
  if (br) cands.push(path.join(br, 'bin', exe));
  for (const c of cands) {
    try { if (fs.existsSync(c) && !fs.statSync(c).isDirectory()) return c; } catch { /* ignore */ }
  }
  return null;
}

export async function runSingBoxCheck(workDir, explicitBoxRoot, content) {
  const bin = findSingBoxBin(workDir, explicitBoxRoot);
  if (!bin) return { ok: false, skipped: true, output: '未找到 sing-box 可执行文件，跳过内核预检。' };
  let created = false;
  const tmpPath = path.join(workDir, `.config.check.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp.json`);
  try {
    const fd = fs.openSync(tmpPath, 'wx', 0o600);
    created = true;
    try {
      // Disk pre-checks must give the core exactly the bytes it will start with.
      fs.writeFileSync(fd, Buffer.isBuffer(content) ? content : normalizeLF(content));
    } finally { fs.closeSync(fd); }
    const { stdout, stderr } = await execFileAsync(bin, ['check', '-D', workDir, '-c', tmpPath, '--disable-color'], {
      cwd: workDir, timeout: 15000, windowsHide: true
    });
    const out = [stdout, stderr].filter(Boolean).join('\n').trim();
    return { ok: true, output: out || 'sing-box check 通过（0 错误）' };
  } catch (err) {
    const out = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim();
    return { ok: false, output: out || 'sing-box check 失败' };
  } finally {
    try { if (created) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  }
}

export async function getCoreVersion(bin) {
  if (!bin) return null;
  try {
    const { stdout } = await execFileAsync(bin, ['version'], { timeout: 5000, windowsHide: true });
    const first = stdout.split(/\r?\n/).find((l) => l.trim().startsWith('sing-box version'));
    return first ? first.trim() : stdout.trim().split(/\r?\n/)[0];
  } catch { return null; }
}

export function spawnDetached(command, argv, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid);
    });
  });
}

export async function isSingBoxRunning(workDir, bin, target) {
  // 旧版调用方只传 binName。仅探测默认工作区中的同名内核，避免误认其他实例。
  if (arguments.length < 2) {
    const name = workDir || 'sing-box';
    if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) return false;
    workDir = path.resolve(process.env.SINGBOX_DIR || process.cwd());
    const exe = isWindows() && !name.toLowerCase().endsWith('.exe') ? name + '.exe' : name;
    bin = [path.join(workDir, exe), path.join(path.dirname(workDir), 'bin', exe)].find(p => fs.existsSync(p));
  }
  if (!bin) return false;
  try {
    if (isWindows()) return await windowsProcess(workDir, bin, false, target);
    const executable = fs.realpathSync(bin);
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        if (fs.realpathSync(`/proc/${pid}/exe`) !== executable) continue;
        const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
        if (!args.includes('run')) continue;
        const index = args.indexOf('-D');
        const dir = index < 0 ? fs.realpathSync(`/proc/${pid}/cwd`) : args[index + 1];
        if (dir && path.isAbsolute(dir) && pathKey(dir) === pathKey(workDir)) return true;
      } catch { /* 进程已退出或不可访问 */ }
    }
  } catch { /* 无法确认工作区归属 */ }
  return false;
}

async function runScript(script, action) {
  const shell = fs.existsSync('/system/bin/sh') ? '/system/bin/sh' : 'sh';
  try {
    await execFileAsync(shell, [script, action], { cwd: path.dirname(script), timeout: 30000 });
  } catch {
    throw httpError(502, `${path.basename(script)} ${action} 失败，请检查服务日志`);
  }
}

function proxyScripts(root) {
  return [['box.tproxy', 'stop', 'start'], ['box.iptables', 'disable', 'enable']]
    .map(([name, stop, start]) => ({ path: resolveSafeFilePath(root, 'scripts/' + name), stop, start }))
    .filter(script => fs.existsSync(script.path));
}

export async function stopProxy(root, required = false) {
  const scripts = proxyScripts(root);
  if (!scripts.length && required) throw httpError(409, '未找到清链脚本，未切换 Core 模式');
  const errors = [], stopped = [];
  const restore = async () => {
    const failures = [];
    for (const script of stopped) {
      try { await runScript(script.path, script.start); } catch (err) { failures.push(err.message); }
    }
    if (failures.length) throw httpError(502, failures.join('\n'));
  };
  for (const script of scripts) {
    try {
      await runScript(script.path, script.stop);
      stopped.push(script);
    } catch (err) { errors.push(err.message); }
  }
  if (errors.length) {
    if (required) await restore();
    throw httpError(502, errors.join('\n'));
  }
  return restore;
}

async function boxAction(workDir, root, action) {
  if (!root || pathKey(path.join(root, 'sing-box')) !== pathKey(workDir)) {
    throw httpError(409, 'box4 服务与当前工作目录不匹配');
  }
  const service = resolveSafeFilePath(root, 'scripts/box.service');
  if (!fs.existsSync(service) && action !== 'recover') throw httpError(409, '未找到 box.service');
  if (action !== 'start') {
    const errors = [];
    try { await stopProxy(root); } catch (e) { errors.push(e.message); }
    try { await runScript(service, 'stop'); } catch (e) { errors.push(e.message); }
    if (errors.length) throw httpError(502, errors.join('\n'));
  }
  if (action === 'start' || action === 'restart') {
    await runScript(service, 'start');
    const [proxy] = proxyScripts(root);
    if (proxy && detectBox4Info(workDir, root)?.rawProxyModeNum !== 3) await runScript(proxy.path, proxy.start);
  }
  return { ok: true, message: `box4 ${action} 脚本执行完成` };
}

async function windowsAction(workDir, bin, action, target) {
  if (action !== 'start') {
    let running;
    try {
      if (!bin) throw new Error();
      await windowsProcess(workDir, bin, true, target);
      if (action !== 'restart') running = await windowsProcess(workDir, bin, false);
    } catch {
      return { ok: false, message: '停止失败或无法确认进程归属，未清理 DNS' };
    }
    if (running) {
      return { ok: action === 'stop', running, message: '当前工作区仍有内核运行，已保留 DNS 设置' };
    }
    if (action !== 'restart') {
      const legacyConfig = action === 'recover' ? path.relative(workDir, target) : null;
      try { await recoverDns(workDir, legacyConfig); }
      catch { return { ok: false, running: false, message: '当前工作区 NRPT 清理或 DNS 刷新失败' }; }
      return {
        ok: true, running: false,
        message: action === 'recover' ? '已处理本工作区进程并刷新 DNS，保留归属不明的 NRPT 规则' : '当前工作区内核已停止'
      };
    }
  }
  const script = resolveSafeFilePath(workDir, 'sing-box.start.vbs');
  if (fs.existsSync(script) && pathKey(target) === pathKey(path.join(workDir, 'config.json'))) {
    await execFileAsync('wscript.exe', ['//B', script], { cwd: workDir, windowsHide: true, timeout: 35000 });
    return { ok: true, message: '已调用 sing-box.start.vbs，运行状态请刷新确认' };
  }
  await spawnDetached(bin, ['run', '-D', workDir, '-c', target], workDir);
  return { ok: true, message: '已创建内核进程，运行状态请刷新确认' };
}

export async function controlService(workDir, explicitBoxRoot, rawAction, configFile = 'config.json') {
  const action = rawAction === 'emergency-recover' ? 'recover' : rawAction;
  if (!['status', 'start', 'stop', 'restart', 'recover'].includes(action)) return { ok: false, message: '未知服务动作' };
  try {
    const bin = findSingBoxBin(workDir, explicitBoxRoot);
    const rel = configFile || 'config.json';
    const target = resolveSafeFilePath(workDir, rel);
    if (action === 'status') {
      const running = await isSingBoxRunning(workDir, bin, target);
      return { ok: true, running, message: running ? '当前工作区内核运行中' : '未检测到当前工作区内核' };
    }
    if (action === 'start' || action === 'restart') {
      if (!isWindows() && target !== path.join(workDir, 'config.json')) {
        return { ok: false, message: 'box.service 仅支持 config.json，请先激活所选配置' };
      }
      const bytes = readBytes(target);
      const content = decodeText(bytes);
      if (!content.trim()) return { ok: false, message: '目标配置为空' };
      parseConfig(content);
      if (!bin) return { ok: false, message: '未找到可预检的内核，已中止启动' };
      const chk = await runSingBoxCheck(workDir, explicitBoxRoot, bytes);
      if (!chk.ok) return { ok: false, message: 'sing-box check 未通过，已中止启动', check: chk };
      if (!readBytes(resolveSafeFilePath(workDir, rel)).equals(bytes)) {
        return { ok: false, message: '目标配置已变化，已中止启动' };
      }
    }
    if (isWindows()) return await windowsAction(workDir, bin, action, target);
    return await boxAction(workDir, resolveBoxRoot(workDir, explicitBoxRoot), action);
  } catch (err) {
    return { ok: false, message: err.statusCode ? err.message : '服务操作失败，请检查配置、可执行文件及权限' };
  }
}
