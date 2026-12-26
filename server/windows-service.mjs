import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { readConfigFile, resolveSafeFilePath } from './fs-utils.mjs';

const run = promisify(execFile);

async function powershell(workDir, command, vars = {}) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'\n" + command], {
    cwd: workDir, windowsHide: true, timeout: 12000,
    env: { ...process.env, SB_EDIT_DIR: workDir, ...vars }
  });
  return stdout.trim();
}

// 路径经环境变量传入。检查可执行文件、run 参数和绝对工作区，再以启动时间复核 PID。
export async function windowsProcess(workDir, bin, stop, target) {
  if (stop && !target) throw new Error('Missing config');
  const script = fs.readFileSync(new URL('./windows-process.ps1', import.meta.url), 'utf8');
  const result = await powershell(workDir, script, {
    SB_EDIT_EXE: bin, SB_EDIT_STOP: stop ? '1' : '0', SB_EDIT_CONFIG: target ?? ''
  });
  if (result !== 'True' && result !== 'False') throw new Error('Unconfirmed process state');
  return result === 'True';
}

export function tunPrefixes(workDir, configFile = 'config.json') {
  const prefixes = [];
  try {
    const { inbounds } = readConfigFile(resolveSafeFilePath(workDir, configFile)).config;
    if (!Array.isArray(inbounds)) return '';
    for (const inbound of inbounds) {
      if (inbound?.type !== 'tun') continue;
      for (const key of ['address', 'inet4_address', 'inet6_address']) {
        const field = inbound[key];
        for (const value of Array.isArray(field) ? field : [field]) {
          if (typeof value !== 'string' || !/^[a-f\d:.]+\/[1-9]\d{0,2}$/i.test(value)) continue;
          const [ip, bits] = value.split('/');
          const family = isIP(ip);
          if (!family || Number(bits) > (family === 4 ? 32 : 128)) continue;
          if (key !== 'address' && key !== 'inet' + family + '_address') continue;
          prefixes.push(value);
          if (prefixes.length > 256) return '';
        }
      }
    }
  } catch { return ''; }
  return prefixes.join(',');
}

export async function recoverDns(workDir, legacyConfig) {
  const script = fs.readFileSync(new URL('./recover-nrpt.ps1', import.meta.url), 'utf8');
  await powershell(workDir, script + '\nClear-DnsClientCache', {
    SB_EDIT_DIR: path.resolve(workDir), SB_EDIT_TUN: legacyConfig ? tunPrefixes(workDir, legacyConfig) : ''
  });
}
