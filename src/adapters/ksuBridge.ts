import type {
  BackupEntry,
  Box4ConfigInfo,
  CheckResult,
  DirEntry,
  EnvInfo,
  LogResult,
  PlatformBridge,
  ServiceResult,
  WriteResult
} from '../core/types';

declare global {
  interface Window {
    ksu?: {
      exec: (cmd: string, options: string, callbackName: string) => void;
      toast?: (msg: string) => void;
      fullScreen?: (enable: boolean) => void;
    };
    [key: string]: any;
  }
}

let cbSeq = 0;

function ksuExec(cmd: string, options: Record<string, any> = {}): Promise<{ errno: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!window.ksu || typeof window.ksu.exec !== 'function') {
      reject(new Error('KernelSU JS API 不可用'));
      return;
    }
    const cbName = `__sbe_ksu_cb_${Date.now()}_${++cbSeq}`;
    window[cbName] = (errno: number, stdout: string, stderr: string) => {
      try {
        delete window[cbName];
      } catch {
        window[cbName] = undefined;
      }
      resolve({ errno: Number(errno), stdout: stdout || '', stderr: stderr || '' });
    };
    try {
      window.ksu.exec(cmd, JSON.stringify(options), cbName);
    } catch (e) {
      delete window[cbName];
      reject(e);
    }
  });
}

function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return '';
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function parseShellKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let val = m[2].trim();
    // Strip inline comment outside quotes
    if (val.startsWith('"') || val.startsWith("'")) {
      const q = val[0];
      const endIdx = val.indexOf(q, 1);
      if (endIdx !== -1) val = val.slice(1, endIdx);
    } else {
      const hashIdx = val.indexOf('#');
      if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
    }
    out[m[1]] = val;
    out[m[1].toLowerCase()] = val;
  }
  return out;
}

function parseNum(v?: string): number | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseBool(v?: string): boolean | null {
  if (!v) return null;
  const low = v.toLowerCase();
  if (low === 'true' || low === '1' || low === 'enable' || low === 'yes') return true;
  if (low === 'false' || low === '0' || low === 'disable' || low === 'no') return false;
  return null;
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export class KsuBridge implements PlatformBridge {
  readonly kind = 'ksu' as const;
  private workDir = '/data/adb/box/sing-box';
  private binPath = '/data/adb/box/bin/sing-box';
  private boxRoot = '/data/adb/box';

  constructor() {
    try {
      const saved = localStorage.getItem('sbe_ksu_workdir');
      if (saved && saved.startsWith('/')) this.workDir = saved;
    } catch {
      // ignore
    }
  }

  toast(msg: string) {
    try {
      window.ksu?.toast?.(msg);
    } catch {
      // ignore
    }
  }

  private safeJoin(rel: string): string {
    const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.split('/').includes('..')) throw new Error('非法相对路径');
    return `${this.workDir.replace(/\/+$/, '')}/${clean}`;
  }

  private async readAbsFile(absPath: string): Promise<string | null> {
    const r = await ksuExec(`if [ -f ${sq(absPath)} ]; then base64 ${sq(absPath)}; else exit 44; fi`);
    if (r.errno !== 0) return null;
    return base64ToUtf8(r.stdout);
  }

  private async writeAbsFileAtomic(absPath: string, content: string): Promise<void> {
    const dir = absPath.slice(0, absPath.lastIndexOf('/')) || '/';
    const b64 = utf8ToBase64(content);
    const tmpB64 = `${absPath}.sbe.${Date.now()}.b64`;
    const tmpOut = `${absPath}.sbe.${Date.now()}.tmp`;

    const init = await ksuExec(`mkdir -p ${sq(dir)} && : > ${sq(tmpB64)}`);
    if (init.errno !== 0) throw new Error(init.stderr || '创建临时文件失败');

    // Write in 24KB chunks to stay well under Android shell ARG_MAX
    const CHUNK = 24000;
    try {
      for (let i = 0; i < b64.length; i += CHUNK) {
        const part = b64.slice(i, i + CHUNK);
        const w = await ksuExec(`printf '%s' ${sq(part)} >> ${sq(tmpB64)}`);
        if (w.errno !== 0) throw new Error(w.stderr || '写入分片失败');
      }
      const dec = await ksuExec(
        `base64 -d ${sq(tmpB64)} > ${sq(tmpOut)} && chmod 0644 ${sq(tmpOut)} && mv -f ${sq(tmpOut)} ${sq(absPath)} && rm -f ${sq(tmpB64)}`
      );
      if (dec.errno !== 0) throw new Error(dec.stderr || 'Base64 解码或替换文件失败');
    } catch (e) {
      await ksuExec(`rm -f ${sq(tmpB64)} ${sq(tmpOut)}`).catch(() => {});
      throw e;
    }
  }

  private async detectBox4(): Promise<Box4ConfigInfo | null> {
    // Primary: box4magisk (/data/adb/box/scripts/box.config + optional tproxy.conf)
    const boxConfigPath = `${this.boxRoot}/scripts/box.config`;
    const tproxyConfPath = `${this.boxRoot}/scripts/tproxy.conf`;
    const settingsIniPath = `${this.boxRoot}/settings.ini`;

    const [boxCfg, tproxyCfg, settingsIni] = await Promise.all([
      this.readAbsFile(boxConfigPath),
      this.readAbsFile(tproxyConfPath),
      this.readAbsFile(settingsIniPath)
    ]);

    if (boxCfg !== null) {
      const kv = {
        ...parseShellKeyValues(boxCfg),
        ...(tproxyCfg ? parseShellKeyValues(tproxyCfg) : {})
      };
      return {
        variant: 'box4magisk',
        configFile: boxConfigPath,
        binName: kv['bin_name'] || 'sing-box',
        proxyMode: kv['proxy_mode'] || 'blacklist',
        proxyMethod: (kv['proxy_method'] || kv['network_mode'] || 'TPROXY').toUpperCase(),
        tproxyPort: parseNum(kv['tproxy_port']),
        redirPort: parseNum(kv['redir_port']),
        tunDevice: kv['tun_device'] || 'tun0',
        ipv6: parseBool(kv['ipv6']),
        raw: kv
      };
    }

    if (settingsIni !== null) {
      const kv = parseShellKeyValues(settingsIni);
      return {
        variant: 'bfr',
        configFile: settingsIniPath,
        binName: kv['bin_name'] || 'sing-box',
        proxyMode: kv['proxy_mode'] || 'blacklist',
        proxyMethod: (kv['network_mode'] || kv['proxy_method'] || 'tproxy').toUpperCase(),
        tproxyPort: parseNum(kv['tproxy_port']),
        redirPort: parseNum(kv['redir_port']),
        tunDevice: kv['tun_device'] || 'tun0',
        ipv6: parseBool(kv['ipv6']),
        raw: kv
      };
    }

    return null;
  }

  async getEnv(): Promise<EnvInfo> {
    const [binCheck, verRes, runRes, box4] = await Promise.all([
      ksuExec(`if [ -x ${sq(this.binPath)} ]; then echo 1; elif [ -x ${sq(this.workDir + '/sing-box')} ]; then echo 2; else echo 0; fi`),
      ksuExec(`if [ -x ${sq(this.binPath)} ]; then ${sq(this.binPath)} version 2>/dev/null | head -n 1; elif [ -x ${sq(this.workDir + '/sing-box')} ]; then ${sq(this.workDir + '/sing-box')} version 2>/dev/null | head -n 1; fi`),
      ksuExec(`pidof sing-box >/dev/null 2>&1 && echo 1 || echo 0`),
      this.detectBox4()
    ]);
    const foundFlag = binCheck.stdout.trim();
    const resolvedBin = foundFlag === '1' ? this.binPath : foundFlag === '2' ? `${this.workDir}/sing-box` : null;
    if (resolvedBin) this.binPath = resolvedBin;
    return {
      adapter: 'ksu',
      platform: 'android-kernelsu',
      workDir: this.workDir,
      binPath: resolvedBin,
      coreVersion: verRes.stdout.trim() || null,
      running: runRes.stdout.trim() === '1',
      box4
    };
  }

  async setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }> {
    const clean = workDir.trim().replace(/\/+$/, '');
    const r = await ksuExec(`[ -d ${sq(clean)} ] && echo 1 || echo 0`);
    if (r.stdout.trim() !== '1') throw new Error(`目录不存在: ${clean}`);
    this.workDir = clean;
    try { localStorage.setItem('sbe_ksu_workdir', clean); } catch { /* ignore */ }
    return { ok: true, workDir: clean };
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const target = rel === '.' ? this.workDir : this.safeJoin(rel);
    const cmd = `if [ -d ${sq(target)} ]; then for f in ${sq(target)}/*; do [ -e "$f" ] || continue; name=$(basename "$f"); if [ -d "$f" ]; then t=directory; sz=0; else t=file; sz=$(wc -c < "$f" 2>/dev/null || echo 0); fi; echo "$t|$sz|$name"; done; fi`;
    const r = await ksuExec(cmd);
    if (r.errno !== 0 || !r.stdout.trim()) return [];
    return r.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [type, sz, ...rest] = line.split('|');
        return {
          name: rest.join('|'),
          type: type === 'directory' ? 'directory' : 'file',
          bytes: Number(sz) || 0,
          mtime: 0
        };
      });
  }

  async readFile(rel: string): Promise<{ content: string; bytes: number; mtime: number }> {
    const abs = this.safeJoin(rel);
    const content = await this.readAbsFile(abs);
    if (content === null) throw new Error(`文件不存在: ${abs}`);
    return { content, bytes: new TextEncoder().encode(content).length, mtime: Date.now() };
  }

  async checkConfig(content: string): Promise<CheckResult> {
    const tmp = `${this.workDir}/.config.check.${Date.now()}.tmp.json`;
    const binExists = await ksuExec(`[ -x ${sq(this.binPath)} ] && echo 1 || echo 0`);
    if (binExists.stdout.trim() !== '1') {
      return { ok: false, skipped: true, output: `未找到可执行内核 ${this.binPath}，跳过预检。` };
    }
    try {
      await this.writeAbsFileAtomic(tmp, content);
      const r = await ksuExec(`${sq(this.binPath)} check -D ${sq(this.workDir)} -c ${sq(tmp)} --disable-color 2>&1`);
      const out = (r.stdout || r.stderr || '').trim();
      return { ok: r.errno === 0, output: out || (r.errno === 0 ? 'sing-box check 通过（0 错误）' : `exit ${r.errno}`) };
    } finally {
      await ksuExec(`rm -f ${sq(tmp)}`).catch(() => {});
    }
  }

  async writeFile(
    rel: string,
    content: string,
    opts: { backup?: boolean; checkBeforeWrite?: boolean } = {}
  ): Promise<WriteResult> {
    const abs = this.safeJoin(rel);
    let checkResult: CheckResult | null = null;

    if (opts.checkBeforeWrite && rel.toLowerCase().endsWith('config.json')) {
      checkResult = await this.checkConfig(content);
      if (!checkResult.ok && !checkResult.skipped) {
        return { ok: false, rel, error: 'sing-box check 未通过，已阻止写入', check: checkResult };
      }
    }

    let backupName: string | null = null;
    if (opts.backup !== false) {
      const bdir = `${this.workDir}/.editor-backups`;
      const safeBase = rel.replace(/[\\/]/g, '_');
      backupName = `${safeBase}.${timestamp()}.bak`;
      await ksuExec(
        `if [ -f ${sq(abs)} ]; then mkdir -p ${sq(bdir)} && cp -f ${sq(abs)} ${sq(`${bdir}/${backupName}`)}; ls -1t ${sq(bdir)} | tail -n +26 | while read f; do rm -f ${sq(bdir)}/"$f"; done; fi`
      );
    }

    await this.writeAbsFileAtomic(abs, content);
    return { ok: true, rel, backupName, check: checkResult };
  }

  async listBackups(): Promise<BackupEntry[]> {
    const bdir = `${this.workDir}/.editor-backups`;
    const r = await ksuExec(
      `if [ -d ${sq(bdir)} ]; then ls -1t ${sq(bdir)} | while read f; do [ -f ${sq(bdir)}/"$f" ] || continue; sz=$(wc -c < ${sq(bdir)}/"$f" 2>/dev/null || echo 0); echo "$sz|$f"; done; fi`
    );
    if (r.errno !== 0 || !r.stdout.trim()) return [];
    return r.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const idx = line.indexOf('|');
        return {
          bytes: Number(line.slice(0, idx)) || 0,
          name: line.slice(idx + 1),
          mtime: 0
        };
      });
  }

  async readBackup(name: string): Promise<string> {
    const safe = name.replace(/[/\\]/g, '');
    const content = await this.readAbsFile(`${this.workDir}/.editor-backups/${safe}`);
    if (content === null) throw new Error('备份文件不存在');
    return content;
  }

  async controlService(action: 'start' | 'stop' | 'restart' | 'status' | 'recover'): Promise<ServiceResult> {
    if (action === 'status') {
      const r = await ksuExec(`pidof sing-box >/dev/null 2>&1 && echo 1 || echo 0`);
      const running = r.stdout.trim() === '1';
      return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
    }

    const svc = `${this.boxRoot}/scripts/box.service`;
    const tproxy = `${this.boxRoot}/scripts/box.tproxy`;
    const ipt = `${this.boxRoot}/scripts/box.iptables`;

    const netScript = `if [ -f ${sq(tproxy)} ]; then NET=${sq(tproxy)}; EN=start; DIS=stop; elif [ -f ${sq(ipt)} ]; then NET=${sq(ipt)}; EN=enable; DIS=disable; else NET=""; fi`;
    const precheck = `[ ! -x ${sq(this.binPath)} ] || ${sq(this.binPath)} check -D ${sq(this.workDir)} -c ${sq(this.workDir + '/config.json')} --disable-color 2>&1`;

    let cmd = '';
    if (action === 'start') {
      cmd = `${netScript}; (${precheck}) && sh ${sq(svc)} start 2>&1 && { [ -z "$NET" ] || sh "$NET" "$EN" 2>&1; }`;
    } else if (action === 'stop') {
      cmd = `${netScript}; [ -n "$NET" ] && sh "$NET" "$DIS" 2>&1; sh ${sq(svc)} stop 2>&1`;
    } else if (action === 'recover') {
      cmd = `[ -f ${sq(tproxy)} ] && sh ${sq(tproxy)} stop 2>&1; [ -f ${sq(ipt)} ] && sh ${sq(ipt)} disable 2>&1; sh ${sq(svc)} stop 2>&1; killall sing-box 2>/dev/null || true; echo "已撤回透明代理并停止内核"`;
    } else {
      cmd = `${netScript}; (${precheck}) && { [ -n "$NET" ] && sh "$NET" "$DIS" 2>&1; sh ${sq(svc)} stop 2>&1; sleep 1; sh ${sq(svc)} start 2>&1 && { [ -z "$NET" ] || sh "$NET" "$EN" 2>&1; }; }`;
    }
    const r = await ksuExec(cmd);
    const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
    return {
      ok: r.errno === 0,
      message: out || (r.errno === 0 ? `box4magisk ${action} 完成` : `执行失败 (errno=${r.errno})`)
    };
  }

  async readLogs(rel?: string, tail = 150): Promise<LogResult> {
    const candidates = [
      `${this.boxRoot}/run/runs.log`,
      `${this.boxRoot}/run/sing-box.log`,
      `${this.boxRoot}/run/error.log`,
      `${this.workDir}/sing-box.log`
    ];
    const checkCmd = candidates.map((p) => `[ -f ${sq(p)} ] && echo ${sq(p)}`).join('; ');
    const av = await ksuExec(checkCmd);
    const available = av.stdout.split(/\r?\n/).filter(Boolean);
    const target = rel && available.includes(rel) ? rel : available[0] || null;
    if (!target) return { file: null, available: [], content: '' };
    const r = await ksuExec(`tail -n ${Math.min(tail, 500)} ${sq(target)} | base64`);
    return { file: target, available, content: r.errno === 0 ? base64ToUtf8(r.stdout) : r.stderr };
  }
}
