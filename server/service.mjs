import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { isWindows, normalizeLF, resolveSafeFilePath } from './fs-utils.mjs';
import { detectBox4Info, resolveBoxRoot } from './box4.mjs';

const execFileAsync = promisify(execFile);

export function findSingBoxBin(workDir, explicitBoxRoot) {
  const exe = isWindows() ? 'sing-box.exe' : 'sing-box';
  const b4 = detectBox4Info(workDir, explicitBoxRoot);
  const br = resolveBoxRoot(workDir, explicitBoxRoot);
  const cands = [];
  if (b4?.binName) {
    const bn = isWindows() && !b4.binName.toLowerCase().endsWith('.exe') ? `${b4.binName}.exe` : b4.binName;
    if (br) cands.push(path.join(br, 'bin', bn));
    cands.push(path.join(workDir, bn));
  }
  cands.push(path.join(workDir, exe), path.join(path.dirname(workDir), 'bin', exe));
  if (br) cands.push(path.join(br, 'bin', exe));
  if (!isWindows()) cands.push('/data/adb/box/bin/sing-box', '/data/adb/box/bin/sing-box15', '/data/adb/box/bin/sing-box14');
  for (const c of cands) {
    try { if (fs.existsSync(c) && !fs.statSync(c).isDirectory()) return c; } catch { /* ignore */ }
  }
  return null;
}

export async function runSingBoxCheck(workDir, explicitBoxRoot, content) {
  const bin = findSingBoxBin(workDir, explicitBoxRoot);
  if (!bin) return { ok: false, skipped: true, output: '未找到 sing-box 可执行文件，跳过内核预检。' };
  const tmpPath = path.join(workDir, `.config.check.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp.json`);
  try {
    fs.writeFileSync(tmpPath, normalizeLF(content), 'utf8');
    const { stdout, stderr } = await execFileAsync(bin, ['check', '-D', workDir, '-c', tmpPath, '--disable-color'], {
      cwd: workDir, timeout: 15000, windowsHide: true
    });
    const out = [stdout, stderr].filter(Boolean).join('\n').trim();
    return { ok: true, output: out || 'sing-box check 通过（0 错误）' };
  } catch (err) {
    const out = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim();
    return { ok: false, output: out || 'sing-box check 失败' };
  } finally {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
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

export async function isSingBoxRunning(binName = 'sing-box') {
  try {
    if (isWindows()) {
      const exe = binName.toLowerCase().endsWith('.exe') ? binName : `${binName}.exe`;
      const { stdout } = await execFileAsync('tasklist.exe', ['/FI', `IMAGENAME eq ${exe}`, '/NH'], { timeout: 5000, windowsHide: true });
      return stdout.toLowerCase().includes(exe.toLowerCase());
    }
    const { stdout } = await execFileAsync('pgrep', ['-x', binName], { timeout: 5000 });
    return Boolean(stdout.trim());
  } catch { return false; }
}

export async function controlService(workDir, explicitBoxRoot, rawAction, configFile = 'config.json', skipCheck = false) {
  const action = rawAction === 'emergency-recover' ? 'recover' : rawAction;
  const b4 = detectBox4Info(workDir, explicitBoxRoot);
  const binName = b4?.binName || 'sing-box';
  const startVbs = path.join(workDir, 'sing-box.start.vbs');
  const stopVbs = path.join(workDir, 'sing-box.stop.vbs');
  const bin = findSingBoxBin(workDir, explicitBoxRoot);
  const targetRel = String(configFile || 'config.json').trim().replace(/^\.\//, '') || 'config.json';

  if (action === 'status') {
    const running = await isSingBoxRunning(binName);
    return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
  }

  let targetFull;
  try {
    targetFull = resolveSafeFilePath(workDir, targetRel);
  } catch (err) {
    return { ok: false, message: `非法配置文件路径: ${err.message}` };
  }

  if (!skipCheck && (action === 'start' || action === 'restart') && fs.existsSync(targetFull)) {
    const chk = await runSingBoxCheck(workDir, explicitBoxRoot, fs.readFileSync(targetFull, 'utf8'));
    if (!chk.ok && !chk.skipped) return { ok: false, message: `sing-box check 未通过，已中止：\n${chk.output}` };
  }

  if (isWindows()) {
    if (action === 'start') {
      if (fs.existsSync(startVbs) && targetRel === 'config.json') {
        const child = spawn('wscript.exe', [startVbs], { cwd: workDir, detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        return { ok: true, message: '已调用 sing-box.start.vbs（含 NRPT 防泄漏规则）启动' };
      }
      if (!bin) return { ok: false, message: '未找到 sing-box.exe' };
      const child = spawn(bin, ['run', '-D', workDir, '-c', targetFull], { cwd: workDir, detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return { ok: true, message: `已直接启动 sing-box.exe (${targetRel})` };
    }
    if (action === 'stop') {
      if (fs.existsSync(stopVbs)) {
        await execFileAsync('wscript.exe', [stopVbs], { cwd: workDir, timeout: 15000, windowsHide: true }).catch(() => {});
        return { ok: true, message: '已调用 sing-box.stop.vbs（含清理 NRPT）' };
      }
      await execFileAsync('taskkill.exe', ['/F', '/IM', 'sing-box.exe'], { timeout: 5000, windowsHide: true }).catch(() => {});
      return { ok: true, message: '已终止 sing-box.exe' };
    }
    if (action === 'recover') {
      const logs = [];
      if (fs.existsSync(stopVbs)) {
        await execFileAsync('wscript.exe', [stopVbs], { cwd: workDir, timeout: 15000, windowsHide: true }).catch(() => {});
        logs.push('已调用 stop.vbs');
      }
      await execFileAsync('taskkill.exe', ['/F', '/IM', 'sing-box.exe'], { timeout: 5000, windowsHide: true }).catch(() => {});
      logs.push('已终止 sing-box.exe');
      const ps = "Get-DnsClientNrptRule -EA SilentlyContinue | ? { $_.Comment -like '*sing-box*' -or $_.Namespace -eq '.' } | Remove-DnsClientNrptRule -Force -EA SilentlyContinue; ipconfig /flushdns | Out-Null";
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], { cwd: workDir, timeout: 12000, windowsHide: true }).then(() => logs.push('已清理 NRPT 并刷新 DNS')).catch(() => {});
      return { ok: true, running: await isSingBoxRunning(binName), message: `紧急恢复完成：${logs.join('；')}` };
    }
    if (action === 'restart') {
      if (fs.existsSync(stopVbs)) {
        await execFileAsync('wscript.exe', [stopVbs], { cwd: workDir, timeout: 15000, windowsHide: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 2500));
      } else {
        await execFileAsync('taskkill.exe', ['/F', '/IM', 'sing-box.exe'], { timeout: 5000, windowsHide: true }).catch(() => {});
        await new Promise((r) => setTimeout(r, 800));
      }
      return controlService(workDir, explicitBoxRoot, 'start', targetRel, true);
    }
  }

  const boxRoot = resolveBoxRoot(workDir, explicitBoxRoot);
  const svcScript = boxRoot ? path.join(boxRoot, 'scripts', 'box.service') : '';
  if (!isWindows() && svcScript && fs.existsSync(svcScript)) {
    const shBin = fs.existsSync('/system/bin/sh') ? '/system/bin/sh' : 'sh';
    const tpScript = path.join(boxRoot, 'scripts', 'box.tproxy');
    const iptScript = path.join(boxRoot, 'scripts', 'box.iptables');
    const runSh = async (script, arg) => {
      try {
        const { stdout, stderr } = await execFileAsync(shBin, [script, arg], { cwd: path.dirname(script), timeout: 30000 });
        return { ok: true, out: [stdout, stderr].filter(Boolean).join('\n').trim() };
      } catch (e) {
        return { ok: false, out: [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim() };
      }
    };
    const logs = [];
    let ok = true;
    const pushRes = (r) => { if (r.out) logs.push(r.out); if (!r.ok) ok = false; return r.ok; };
    if (action === 'start') {
      if (pushRes(await runSh(svcScript, 'start'))) {
        if (fs.existsSync(tpScript)) pushRes(await runSh(tpScript, 'start'));
        else if (fs.existsSync(iptScript)) pushRes(await runSh(iptScript, 'enable'));
      }
    } else if (action === 'stop' || action === 'recover') {
      if (fs.existsSync(tpScript)) logs.push((await runSh(tpScript, 'stop')).out);
      if (fs.existsSync(iptScript)) logs.push((await runSh(iptScript, 'disable')).out);
      const r = await runSh(svcScript, 'stop');
      if (r.out) logs.push(r.out);
      if (action === 'stop' && !r.ok) ok = false;
    } else if (action === 'restart') {
      if (fs.existsSync(tpScript)) logs.push((await runSh(tpScript, 'stop')).out);
      else if (fs.existsSync(iptScript)) logs.push((await runSh(iptScript, 'disable')).out);
      logs.push((await runSh(svcScript, 'stop')).out);
      await new Promise((r) => setTimeout(r, 1000));
      if (pushRes(await runSh(svcScript, 'start'))) {
        if (fs.existsSync(tpScript)) pushRes(await runSh(tpScript, 'start'));
        else if (fs.existsSync(iptScript)) pushRes(await runSh(iptScript, 'enable'));
      }
    }
    const running = await isSingBoxRunning(binName);
    return { ok, running, message: logs.filter(Boolean).join('\n') || `box4 ${action} 完成` };
  }
  return { ok: false, message: `当前平台暂未配置自动 ${action}，请在终端或服务管理器操作。` };
}
