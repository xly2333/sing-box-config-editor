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
export async function windowsProcess(workDir, bin, stop) {
  const result = await powershell(workDir, String.raw`
$exe = $env:SB_EDIT_EXE
$dir = $env:SB_EDIT_DIR.TrimEnd('\')
$stop = $env:SB_EDIT_STOP -eq '1'
$found = $false
$name = [IO.Path]::GetFileName($exe)
if ($name -notmatch '^[\w.-]+$') { throw 'Invalid file name' }
foreach ($p in Get-CimInstance Win32_Process -Filter "Name='$name'") {
  if (!$p.ExecutablePath) { if ($stop) { throw 'Unknown owner' }; continue }
  if ($p.ExecutablePath -ne $exe) { continue }
  $argsList = @([regex]::Matches($p.CommandLine, '"[^"]*"|[^\s"]+') | ForEach-Object { $_.Value.Trim('"') })
  if ($argsList -notcontains 'run') { continue }
  $idx = [Array]::IndexOf($argsList, '-D')
  if ($idx -lt 0 -or !$argsList[$idx+1]) { if ($stop) { throw 'Unknown workspace' }; continue }
  if ($argsList[$idx+1].TrimEnd('\') -ne $dir) { continue }
  $cfg = [Array]::IndexOf($argsList, '-c')
  if ($cfg -ge 0) {
    $arg = $argsList[$cfg+1]
    if (![IO.Path]::IsPathRooted($arg)) { $arg = [IO.Path]::Combine($dir, $arg) }
    if (![IO.Path]::GetFullPath($arg).StartsWith($dir + '\', [StringComparison]::OrdinalIgnoreCase)) {
      if ($stop) { throw 'Foreign configuration' }
      continue
    }
  }
  $proc = Get-Process -Id $p.ProcessId
  if ($proc.Path -ne $exe -or [Math]::Abs(($proc.StartTime - $p.CreationDate).TotalMilliseconds) -gt 1) { throw 'Process changed' }
  $found = $true
  if ($stop) {
    Stop-Process -InputObject $proc -Force
    if (!$proc.WaitForExit(5000)) { throw 'Stop timeout' }
  }
}
Write-Output $found
`, { SB_EDIT_EXE: bin, SB_EDIT_STOP: stop ? '1' : '0' });
  return result === 'True';
}

export function tunPrefixes(workDir) {
  const prefixes = [];
  try {
    const { inbounds } = readConfigFile(resolveSafeFilePath(workDir, 'config.json')).config;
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

export async function recoverDns(workDir) {
  const script = fs.readFileSync(new URL('./recover-nrpt.ps1', import.meta.url), 'utf8');
  await powershell(workDir, script + '\nClear-DnsClientCache', {
    SB_EDIT_DIR: path.resolve(workDir), SB_EDIT_TUN: tunPrefixes(workDir)
  });
}
