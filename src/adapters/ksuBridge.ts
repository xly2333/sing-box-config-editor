import { normalizeUtf8Lf } from '../core/jsonc';
import { convertAnyInputToNodes } from '../core/subConvert';
import type {
  BackupEntry,
  Box4ConfigInfo,
  Box4ExtraInfo,
  CheckResult,
  DirEntry,
  EnvInfo,
  LogResult,
  PlatformBridge,
  ProfileEntry,
  ServiceResult,
  SubFetchResult,
  SubscriptionMeta,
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
const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')])/;

function ksuExec(cmd: string, options: Record<string, any> = {}): Promise<{ errno: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!window.ksu || typeof window.ksu.exec !== 'function') {
      reject(new Error('KernelSU JS API 不可用'));
      return;
    }
    const cbName = `__sbe_ksu_cb_${Date.now()}_${++cbSeq}`;
    window[cbName] = (errno: number, stdout: string, stderr: string) => {
      try { delete window[cbName]; } catch { window[cbName] = undefined; }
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
    const line = rawLine.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let val = m[2].trim();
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

function replaceShellKVLine(txt: string, key: string, val: string | number | boolean): string {
  const strVal = typeof val === 'boolean' ? (val ? '1' : '0') : typeof val === 'number' ? String(val) : `"${String(val).replace(/"/g, '\\"')}"`;
  const re = new RegExp(`^(\\s*${key}\\s*=).*$`, 'm');
  if (re.test(txt)) return txt.replace(re, `$1${strVal}`);
  return txt.replace(/\s*$/, '') + `\n${key}=${strVal}\n`;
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

function cleanProfileName(s: string): string {
  return String(s || '').trim().replace(/[/\\]/g, '_').replace(/\.\./g, '').replace(/\.json$/i, '').trim();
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
    } catch { /* ignore */ }
  }

  toast(msg: string) {
    try { window.ksu?.toast?.(msg); } catch { /* ignore */ }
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
    const b64 = utf8ToBase64(normalizeUtf8Lf(content));
    const tmpB64 = `${absPath}.sbe.${Date.now()}.b64`;
    const tmpOut = `${absPath}.sbe.${Date.now()}.tmp`;

    const init = await ksuExec(`mkdir -p ${sq(dir)} && : > ${sq(tmpB64)}`);
    if (init.errno !== 0) throw new Error(init.stderr || '创建临时文件失败');

    const CHUNK = 24000;
    try {
      for (let i = 0; i < b64.length; i += CHUNK) {
        const part = b64.slice(i, i + CHUNK);
        const w = await ksuExec(`printf '%s' ${sq(part)} >> ${sq(tmpB64)}`);
        if (w.errno !== 0) throw new Error(w.stderr || '写入分片失败');
      }
      const dec = await ksuExec(
        `base64 -d ${sq(tmpB64)} > ${sq(tmpOut)} && { if [ -f ${sq(absPath)} ]; then chown --reference=${sq(absPath)} ${sq(tmpOut)} 2>/dev/null || true; chmod --reference=${sq(absPath)} ${sq(tmpOut)} 2>/dev/null || chmod 0644 ${sq(tmpOut)}; else chmod 0644 ${sq(tmpOut)}; fi; } && mv -f ${sq(tmpOut)} ${sq(absPath)} && rm -f ${sq(tmpB64)}`
      );
      if (dec.errno !== 0) throw new Error(dec.stderr || 'Base64 解码或替换文件失败');
    } catch (e) {
      await ksuExec(`rm -f ${sq(tmpB64)} ${sq(tmpOut)}`).catch(() => {});
      throw e;
    }
  }

  private async detectBox4(): Promise<Box4ConfigInfo | null> {
    const boxConfigPath = `${this.boxRoot}/scripts/box.config`;
    const tproxyConfPath = `${this.boxRoot}/scripts/tproxy.conf`;
    const settingsIniPath = `${this.boxRoot}/settings.ini`;

    const [boxCfg, tproxyCfg, settingsIni] = await Promise.all([
      this.readAbsFile(boxConfigPath),
      this.readAbsFile(tproxyConfPath),
      this.readAbsFile(settingsIniPath)
    ]);

    if (boxCfg !== null || tproxyCfg !== null) {
      const kv = {
        ...(boxCfg ? parseShellKeyValues(boxCfg) : {}),
        ...(tproxyCfg ? parseShellKeyValues(tproxyCfg) : {})
      };
      const rawMode = kv['PROXY_MODE'] !== undefined ? Number(kv['PROXY_MODE']) : null;
      const method = kv['proxy_method']
        ? kv['proxy_method'].toUpperCase()
        : rawMode === 2
          ? 'REDIRECT'
          : rawMode === 3
            ? 'CORE'
            : 'TPROXY';
      return {
        variant: 'box4magisk',
        configFile: tproxyCfg !== null ? tproxyConfPath : boxConfigPath,
        binName: kv['bin_name'] || 'sing-box',
        proxyMode: kv['APP_PROXY_MODE'] || kv['proxy_mode'] || 'blacklist',
        proxyMethod: method,
        rawProxyModeNum: rawMode,
        tproxyPort: parseNum(kv['tproxy_port'] || kv['PROXY_TCP_PORT']),
        redirPort: parseNum(kv['redir_port'] || kv['REDIR_PORT']),
        tunDevice: kv['tun_device'] || 'tun0',
        ipv6: kv['PROXY_IPV6'] !== undefined ? kv['PROXY_IPV6'] === '1' : parseBool(kv['ipv6']),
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

  async listConfigFiles(): Promise<string[]> {
    const entries = await this.listDir('.');
    const files = entries
      .filter((e) => {
        if (e.type !== 'file' || e.name.startsWith('.')) return false;
        const low = e.name.toLowerCase();
        if (low.endsWith('.tmp.json') || low.includes('.bak-')) return false;
        return /^config\.json/i.test(e.name) || /\.(json|jsonc)$/i.test(e.name);
      })
      .map((e) => e.name);
    files.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
    return files.length ? files : ['config.json'];
  }

  async getEnv(): Promise<EnvInfo> {
    const [binCheck, verRes, runRes, box4, cfgFiles] = await Promise.all([
      ksuExec(`if [ -x ${sq(this.binPath)} ]; then echo 1; elif [ -x ${sq(this.workDir + '/sing-box')} ]; then echo 2; else echo 0; fi`),
      ksuExec(`if [ -x ${sq(this.binPath)} ]; then ${sq(this.binPath)} version 2>/dev/null | head -n 1; elif [ -x ${sq(this.workDir + '/sing-box')} ]; then ${sq(this.workDir + '/sing-box')} version 2>/dev/null | head -n 1; fi`),
      ksuExec(`pidof sing-box >/dev/null 2>&1 && echo 1 || echo 0`),
      this.detectBox4(),
      this.listConfigFiles()
    ]);
    const foundFlag = binCheck.stdout.trim();
    const resolvedBin = foundFlag === '1' ? this.binPath : foundFlag === '2' ? `${this.workDir}/sing-box` : null;
    if (resolvedBin) this.binPath = resolvedBin;
    return {
      adapter: 'ksu',
      platform: 'android-kernelsu',
      workDir: this.workDir,
      configFiles: cfgFiles,
      binPath: resolvedBin,
      coreVersion: verRes.stdout.trim() || null,
      running: runRes.stdout.trim() === '1',
      box4
    };
  }

  async setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }> {
    let clean = workDir.trim().replace(/\/+$/, '');
    const subCheck = await ksuExec(`if [ ! -f ${sq(clean + '/config.json')} ] && [ -f ${sq(clean + '/sing-box/config.json')} ]; then echo SUB; elif [ -d ${sq(clean)} ]; then echo OK; else echo NO; fi`);
    const flag = subCheck.stdout.trim();
    if (flag === 'NO') throw new Error(`目录不存在: ${clean}`);
    if (flag === 'SUB') {
      this.boxRoot = clean;
      clean = `${clean}/sing-box`;
    } else if (clean.endsWith('/sing-box')) {
      this.boxRoot = clean.slice(0, -'/sing-box'.length) || '/data/adb/box';
    }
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
        return { name: rest.join('|'), type: type === 'directory' ? 'directory' : 'file', bytes: Number(sz) || 0, mtime: 0 };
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

  async writeFile(rel: string, content: string, opts: { backup?: boolean; checkBeforeWrite?: boolean } = {}): Promise<WriteResult> {
    const abs = this.safeJoin(rel);
    const relLow = rel.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    let checkResult: CheckResult | null = null;
    if (opts.checkBeforeWrite && !relLow.startsWith('source/') && !relLow.startsWith('ruleset/')) {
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
        `if [ -f ${sq(abs)} ]; then mkdir -p ${sq(bdir)} && cp -f ${sq(abs)} ${sq(`${bdir}/${backupName}`)}; ls -1t ${sq(bdir)} | tail -n +31 | while read f; do rm -f ${sq(bdir)}/"$f"; done; fi`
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
    return r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
      const idx = line.indexOf('|');
      return { bytes: Number(line.slice(0, idx)) || 0, name: line.slice(idx + 1), mtime: 0 };
    });
  }

  async readBackup(name: string): Promise<string> {
    const safe = name.replace(/[/\\]/g, '');
    const content = await this.readAbsFile(`${this.workDir}/.editor-backups/${safe}`);
    if (content === null) throw new Error('备份文件不存在');
    return content;
  }


  async fetchSubscription(opts: { url: string; savePath?: string; tag?: string; proxyUrl?: string }): Promise<SubFetchResult> {
    const u = String(opts.url || '').trim();
    if (!u.startsWith('http://') && !u.startsWith('https://')) {
      return { ok: false, error: '订阅链接须以 http:// 或 https:// 开头' };
    }
    const stamp = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const tmpHdr = `/data/local/tmp/.sbe_hdr_${stamp}`;
    const tmpBody = `/data/local/tmp/.sbe_body_${stamp}`;
    const proxyArg = opts.proxyUrl && opts.proxyUrl !== 'auto' ? `-x ${sq(opts.proxyUrl)} ` : '';
    const curlFind = `if [ -x ${sq(this.boxRoot + '/bin/curl')} ]; then CURL=${sq(this.boxRoot + '/bin/curl')}; elif command -v curl >/dev/null 2>&1; then CURL=curl; else CURL=""; fi`;
    try {
      const cmd = `${curlFind}; if [ -z "$CURL" ]; then echo "NO_CURL" >&2; exit 45; fi; "$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' ${proxyArg}-D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)} && base64 ${sq(tmpBody)}`;
      const r = await ksuExec(cmd);
      if (r.errno !== 0) {
        return { ok: false, error: `拉取失败: ${r.stderr.trim() || ('curl exit ' + r.errno)}` };
      }
      const rawBody = base64ToUtf8(r.stdout);
      const hdrTxt = (await this.readAbsFile(tmpHdr)) || '';
      let uiLine = '';
      for (const ln of hdrTxt.split(/\r?\n/)) {
        if (/^subscription-userinfo\s*:/i.test(ln)) {
          uiLine = ln.slice(ln.indexOf(':') + 1).trim();
        }
      }
      const conv = convertAnyInputToNodes(rawBody);
      if (conv.outbounds.length === 0) {
        return { ok: false, error: '未解析出有效节点（支持 sing-box / Xray / Clash YAML / Base64 / 分享链接）' };
      }
      let meta: SubscriptionMeta | null = null;
      if (uiLine) {
        const m: SubscriptionMeta = {};
        for (const k of ['upload', 'download', 'total', 'expire'] as const) {
          const hit = new RegExp(`${k}\\s*=\\s*(\\d+)`, 'i').exec(uiLine);
          if (hit) m[k] = Number(hit[1]);
        }
        if (Object.keys(m).length > 0) meta = m;
      }
      const out = (uiLine ? `# ${uiLine}\n` : '') + JSON.stringify({ outbounds: conv.outbounds }, null, 2) + '\n';
      let rel = String(opts.savePath || '').trim().replace(/^\.\//, '');
      if (!rel && opts.tag) rel = `source/${opts.tag.replace(/[/\\]/g, '_')}.json`;
      if (rel) {
        await this.writeAbsFileAtomic(this.safeJoin(rel), out);
      }
      return { ok: true, format: conv.format, nodeCount: conv.outbounds.length, meta, savedPath: rel, content: out };
    } finally {
      await ksuExec(`rm -f ${sq(tmpHdr)} ${sq(tmpBody)}`).catch(() => {});
    }
  }

  async listProfiles(): Promise<ProfileEntry[]> {
    const pdir = `${this.workDir}/.editor-profiles`;
    const r = await ksuExec(
      `if [ -d ${sq(pdir)} ]; then ls -1t ${sq(pdir)} | while read f; do case "$f" in *.json) [ -f ${sq(pdir)}/"$f" ] || continue; sz=$(wc -c < ${sq(pdir)}/"$f" 2>/dev/null || echo 0); echo "$sz|$f" ;; esac; done; fi`
    );
    if (r.errno !== 0 || !r.stdout.trim()) return [];
    return r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
      const idx = line.indexOf('|');
      const fn = line.slice(idx + 1);
      return { name: fn.replace(/\.json$/i, ''), bytes: Number(line.slice(0, idx)) || 0, mtime: 0 };
    });
  }

  async saveProfile(name: string, content: string): Promise<{ ok: boolean; name: string }> {
    const nm = cleanProfileName(name);
    if (!nm) throw new Error('方案名称不能为空');
    await this.writeAbsFileAtomic(`${this.workDir}/.editor-profiles/${nm}.json`, content);
    return { ok: true, name: nm };
  }

  async activateProfile(name: string, targetConfig = 'config.json'): Promise<{ ok: boolean; name?: string; content?: string; check?: CheckResult; error?: string }> {
    const nm = cleanProfileName(name);
    const content = nm ? await this.readAbsFile(`${this.workDir}/.editor-profiles/${nm}.json`) : null;
    if (!nm || content === null) return { ok: false, error: '方案不存在' };
    const w = await this.writeFile(targetConfig || 'config.json', content, { backup: true, checkBeforeWrite: true });
    if (!w.ok) return { ok: false, error: w.error || '该方案未通过 sing-box check', check: w.check || undefined };
    return { ok: true, name: nm, content, check: w.check || undefined };
  }

  async deleteProfile(name: string): Promise<{ ok: boolean }> {
    const nm = cleanProfileName(name);
    if (!nm) throw new Error('方案不存在');
    const r = await ksuExec(`rm -f ${sq(`${this.workDir}/.editor-profiles/${nm}.json`)}`);
    return { ok: r.errno === 0 };
  }

  async renameProfile(from: string, to: string): Promise<{ ok: boolean; name: string }> {
    const f = cleanProfileName(from), t = cleanProfileName(to);
    if (!f || !t) throw new Error('名称不能为空');
    const r = await ksuExec(`mv -f ${sq(`${this.workDir}/.editor-profiles/${f}.json`)} ${sq(`${this.workDir}/.editor-profiles/${t}.json`)}`);
    if (r.errno !== 0) throw new Error(r.stderr || '重命名失败');
    return { ok: true, name: t };
  }

  private async locateBox4Cgnat(): Promise<{ fp: string; txt: string; v4: string } | null> {
    for (const fn of ['tproxy.conf', 'box.config']) {
      const fp = `${this.boxRoot}/scripts/${fn}`;
      const txt = await this.readAbsFile(fp);
      if (txt !== null) {
        const kv = parseShellKeyValues(txt);
        const mArr = /^\s*intranet=\(([^)]*)\)/m.exec(txt);
        const v4 = kv['BYPASS_IPv4_LIST'] || kv['BYPASS_IPV4'] || (mArr ? mArr[1].trim().replace(/\s+/g, ' ') : '');
        if (v4 || fn === 'tproxy.conf') return { fp, txt, v4 };
      }
    }
    return null;
  }

  async getBox4Extra(): Promise<Box4ExtraInfo> {
    const loc = await this.locateBox4Cgnat();
    if (!loc) return { available: false };
    const kv = parseShellKeyValues(loc.txt);
    return {
      available: true,
      tproxyConf: loc.fp,
      hasTailscaleCgnatIssue: CGNAT8_RE.test(loc.v4),
      bypassIpv4: loc.v4,
      blockQuic: kv['BLOCK_QUIC'] === '1',
      perfMode: kv['PERFORMANCE_MODE'] === '1',
      proxyMode: kv['PROXY_MODE'] !== undefined ? Number(kv['PROXY_MODE']) : 0,
      proxyIpv6: kv['PROXY_IPV6'] !== undefined ? Number(kv['PROXY_IPV6']) : 0,
      appProxyEnable: kv['APP_PROXY_ENABLE'] === '1',
      appProxyMode: kv['APP_PROXY_MODE'] || 'blacklist',
      bypassAppsList: kv['BYPASS_APPS_LIST'] || '',
      proxyAppsList: kv['PROXY_APPS_LIST'] || ''
    };
  }

  async fixBox4Cgnat(): Promise<{ ok: boolean; message?: string; error?: string }> {
    const loc = await this.locateBox4Cgnat();
    if (!loc) return { ok: false, error: '未找到 tproxy.conf 或 box.config' };
    const baseName = loc.fp.split('/').pop() || 'tproxy.conf';
    if (!CGNAT8_RE.test(loc.v4)) {
      return { ok: true, message: `${baseName} 已放行 Tailscale 网段，无需修改` };
    }
    await ksuExec(`cp -f ${sq(loc.fp)} ${sq(`${loc.fp}.bak`)}`).catch(() => {});
    const next = loc.txt.replace(/\r\n/g, '\n').replace(CGNAT8_RE, '$1100.0.0.0/10 100.128.0.0/9$2');
    await this.writeAbsFileAtomic(loc.fp, next);
    return { ok: true, message: `已修复 ${baseName}（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）` };
  }

  async updateBox4Settings(patch: Record<string, string | number | boolean>): Promise<{ ok: boolean; message?: string; error?: string }> {
    const loc = await this.locateBox4Cgnat();
    if (!loc) return { ok: false, error: '未找到 tproxy.conf 或 box.config' };
    const kv = parseShellKeyValues(loc.txt);
    if (patch.PROXY_MODE !== undefined && String(patch.PROXY_MODE) === '3' && kv['PROXY_MODE'] !== '3') {
      const tproxyScript = `${this.boxRoot}/scripts/box.tproxy`;
      await ksuExec(`if [ -f ${sq(tproxyScript)} ]; then sh ${sq(tproxyScript)} stop >/dev/null 2>&1 || true; fi`).catch(() => {});
    }
    await ksuExec(`cp -f ${sq(loc.fp)} ${sq(`${loc.fp}.bak`)}`).catch(() => {});
    let next = loc.txt.replace(/\r\n/g, '\n');
    const ALLOWED = new Set(['PROXY_MODE', 'PROXY_IPV6', 'PERFORMANCE_MODE', 'BLOCK_QUIC', 'DNS_HIJACK_ENABLE', 'APP_PROXY_ENABLE', 'APP_PROXY_MODE', 'BYPASS_APPS_LIST', 'PROXY_APPS_LIST']);
    for (const [k, v] of Object.entries(patch)) {
      if (ALLOWED.has(k)) next = replaceShellKVLine(next, k, v);
    }
    await this.writeAbsFileAtomic(loc.fp, next);
    return { ok: true, message: `已更新 ${loc.fp.split('/').pop()} 设置` };
  }

  async controlService(action: 'start' | 'stop' | 'restart' | 'status' | 'recover', configFile = 'config.json'): Promise<ServiceResult> {
    if (action === 'status') {
      const r = await ksuExec(`pidof sing-box >/dev/null 2>&1 && echo 1 || echo 0`);
      const running = r.stdout.trim() === '1';
      return { ok: true, running, message: running ? 'sing-box 运行中' : 'sing-box 未运行' };
    }
    const svc = `${this.boxRoot}/scripts/box.service`;
    const tproxy = `${this.boxRoot}/scripts/box.tproxy`;
    const ipt = `${this.boxRoot}/scripts/box.iptables`;
    const netScript = `if [ -f ${sq(tproxy)} ]; then NET=${sq(tproxy)}; EN=start; DIS=stop; elif [ -f ${sq(ipt)} ]; then NET=${sq(ipt)}; EN=enable; DIS=disable; else NET=""; fi`;
    const targetCfg = this.safeJoin(configFile || 'config.json');
    const precheck = `[ ! -x ${sq(this.binPath)} ] || ${sq(this.binPath)} check -D ${sq(this.workDir)} -c ${sq(targetCfg)} --disable-color 2>&1`;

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
    return { ok: r.errno === 0, message: out || (r.errno === 0 ? `box4 ${action} 完成` : `执行失败 (errno=${r.errno})`) };
  }

  async readLogs(rel?: string, tail = 150): Promise<LogResult> {
    const candidates = [
      `${this.boxRoot}/run/run.log`,
      `${this.boxRoot}/run/runs.log`,
      `${this.boxRoot}/run/error_sing-box.log`,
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
