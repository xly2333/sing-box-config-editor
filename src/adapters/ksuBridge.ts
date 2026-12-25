import { normalizeUtf8Lf } from '../core/jsonc';
import {
  ksuControlService,
  ksuDetectBox4,
  ksuFixBox4Cgnat,
  ksuGetBox4Extra,
  ksuReadLogs,
  ksuUpdateBox4Settings,
  type KsuBox4Context
} from './ksuBox4';
import {
  base64ToUtf8,
  cleanProfileName,
  ksuExec,
  sq,
  timestamp,
  utf8ToBase64
} from './ksuShell';
import type {
  BackupEntry,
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

export class KsuBridge implements PlatformBridge {
  readonly kind = 'ksu' as const;
  private workDir = '/data/adb/box/sing-box';
  private binPath = '/data/adb/box/bin/sing-box';
  private boxRoot = '/data/adb/box';

  constructor() {
    try {
      const saved = localStorage.getItem('sbe_ksu_workdir');
      if (saved && saved.startsWith('/')) {
        this.workDir = saved.replace(/\/+$/, '');
        this.syncDerivedPaths();
      }
    } catch { /* ignore */ }
  }

  private syncDerivedPaths() {
    if (this.workDir.endsWith('/sing-box')) {
      this.boxRoot = this.workDir.slice(0, -'/sing-box'.length) || '/data/adb/box';
    }
    this.binPath = `${this.boxRoot}/bin/sing-box`;
  }

  private box4Ctx(): KsuBox4Context {
    return {
      boxRoot: this.boxRoot,
      workDir: this.workDir,
      binPath: this.binPath,
      readAbsFile: (p) => this.readAbsFile(p),
      writeAbsFileAtomic: (p, c) => this.writeAbsFileAtomic(p, c),
      safeJoin: (rel) => this.safeJoin(rel)
    };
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
    const stamp = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const tmpB64 = `${absPath}.sbe.${stamp}.b64`;
    const tmpOut = `${absPath}.sbe.${stamp}.tmp`;

    const init = await ksuExec(`mkdir -p ${sq(dir)} && : > ${sq(tmpB64)}`);
    if (init.errno !== 0) throw new Error(init.stderr || '创建临时文件失败');

    const CHUNK = 24000;
    try {
      for (let i = 0; i < b64.length; i += CHUNK) {
        const w = await ksuExec(`printf '%s' ${sq(b64.slice(i, i + CHUNK))} >> ${sq(tmpB64)}`);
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

  async listConfigFiles(): Promise<string[]> {
    const isCfg = (name: string) => {
      if (name.startsWith('.')) return false;
      const low = name.toLowerCase();
      if (low.endsWith('.tmp.json') || low.includes('.bak-')) return false;
      return /^config\.json/i.test(name) || /\.(json|jsonc)$/i.test(name);
    };
    const entries = await this.listDir('.');
    const files = entries.filter((e) => e.type === 'file' && isCfg(e.name)).map((e) => e.name);
    for (const sub of ['configs', 'confdir']) {
      if (entries.some((e) => e.type === 'directory' && e.name === sub)) {
        const subEntries = await this.listDir(sub);
        for (const se of subEntries) {
          if (se.type === 'file' && isCfg(se.name)) files.push(`${sub}/${se.name}`);
        }
      }
    }
    files.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
    return files.length ? files : ['config.json'];
  }

  async getEnv(): Promise<EnvInfo> {
    const [binCheck, verRes, runRes, box4, cfgFiles] = await Promise.all([
      ksuExec(`if [ -x ${sq(this.binPath)} ]; then echo 1; elif [ -x ${sq(this.workDir + '/sing-box')} ]; then echo 2; else echo 0; fi`),
      ksuExec(`if [ -x ${sq(this.binPath)} ]; then ${sq(this.binPath)} version 2>/dev/null | head -n 1; elif [ -x ${sq(this.workDir + '/sing-box')} ]; then ${sq(this.workDir + '/sing-box')} version 2>/dev/null | head -n 1; fi`),
      ksuExec(`pidof sing-box >/dev/null 2>&1 && echo 1 || echo 0`),
      ksuDetectBox4(this.box4Ctx()),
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
    this.syncDerivedPaths();
    try { localStorage.setItem('sbe_ksu_workdir', clean); } catch { /* ignore */ }
    return { ok: true, workDir: clean };
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const target = rel === '.' ? this.workDir : this.safeJoin(rel);
    const cmd = `if [ -d ${sq(target)} ]; then for f in ${sq(target)}/*; do [ -e "$f" ] || continue; name=$(basename "$f"); if [ -d "$f" ]; then t=directory; sz=0; else t=file; sz=$(wc -c < "$f" 2>/dev/null || echo 0); fi; echo "$t|$sz|$name"; done; fi`;
    const r = await ksuExec(cmd);
    if (r.errno !== 0 || !r.stdout.trim()) return [];
    return r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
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
      backupName = `${rel.replace(/[\\/]/g, '_')}.${timestamp()}.bak`;
      await ksuExec(
        `if [ -f ${sq(abs)} ]; then mkdir -p ${sq(bdir)} && cp -f ${sq(abs)} ${sq(`${bdir}/${backupName}`)}; ls -1t ${sq(bdir)} | tail -n +31 | while IFS= read -r f; do rm -f ${sq(bdir)}/"$f"; done; fi`
      );
    }
    await this.writeAbsFileAtomic(abs, content);
    return { ok: true, rel, backupName, check: checkResult };
  }

  async listBackups(): Promise<BackupEntry[]> {
    const bdir = `${this.workDir}/.editor-backups`;
    const r = await ksuExec(
      `if [ -d ${sq(bdir)} ]; then ls -1t ${sq(bdir)} | while IFS= read -r f; do [ -f ${sq(bdir)}/"$f" ] || continue; sz=$(wc -c < ${sq(bdir)}/"$f" 2>/dev/null || echo 0); echo "$sz|$f"; done; fi`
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
    const curlFind = `if [ -x ${sq(this.boxRoot + '/bin/curl')} ]; then CURL=${sq(this.boxRoot + '/bin/curl')}; elif command -v curl >/dev/null 2>&1; then CURL=curl; else CURL=""; fi`;
    const explicitProxy = opts.proxyUrl && opts.proxyUrl !== 'auto' ? opts.proxyUrl : '';
    const autoProxyCheck = opts.proxyUrl === 'auto'
      ? `PROXY_OPT=""; for p in 7080 7890 10808; do if "$CURL" -s --max-time 1 -x "http://127.0.0.1:$p" http://127.0.0.1:1 >/dev/null 2>&1 || [ $? -eq 52 ] || [ $? -eq 56 ]; then PROXY_OPT="-x http://127.0.0.1:$p"; break; fi; done`
      : '';
    const fetchCmd = explicitProxy
      ? `"$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' -x ${sq(explicitProxy)} -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)}`
      : opts.proxyUrl === 'auto'
        ? `${autoProxyCheck}; "$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)} || { [ -n "$PROXY_OPT" ] && "$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' $PROXY_OPT -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)}; }`
        : `"$CURL" -fsSL -m 25 -A 'sing-box/1.15.0 (sb-edit)' -D ${sq(tmpHdr)} -o ${sq(tmpBody)} ${sq(u)}`;
    try {
      const r = await ksuExec(`${curlFind}; if [ -z "$CURL" ]; then echo "NO_CURL" >&2; exit 45; fi; ${fetchCmd} && base64 ${sq(tmpBody)}`, {}, 40000);
      if (r.errno !== 0) return { ok: false, error: `拉取失败: ${r.stderr.trim() || ('curl exit ' + r.errno)}` };
      const rawBody = base64ToUtf8(r.stdout);
      const hdrTxt = (await this.readAbsFile(tmpHdr)) || '';
      let uiLine = '';
      for (const ln of hdrTxt.split(/\r?\n/)) {
        if (/^subscription-userinfo\s*:/i.test(ln)) uiLine = ln.slice(ln.indexOf(':') + 1).trim();
      }
      const { convertAnyInputToNodes } = await import('../core/subConvert');
      const conv = convertAnyInputToNodes(rawBody);
      if (conv.outbounds.length === 0) return { ok: false, error: '未解析出有效节点' };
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
      if (rel) await this.writeAbsFileAtomic(this.safeJoin(rel), out);
      return { ok: true, format: conv.format, nodeCount: conv.outbounds.length, meta, savedPath: rel, content: out };
    } finally {
      await ksuExec(`rm -f ${sq(tmpHdr)} ${sq(tmpBody)}`).catch(() => {});
    }
  }

  async listProfiles(): Promise<ProfileEntry[]> {
    const pdir = `${this.workDir}/.editor-profiles`;
    const r = await ksuExec(
      `if [ -d ${sq(pdir)} ]; then ls -1t ${sq(pdir)} | while IFS= read -r f; do case "$f" in *.json) [ -f ${sq(pdir)}/"$f" ] || continue; sz=$(wc -c < ${sq(pdir)}/"$f" 2>/dev/null || echo 0); echo "$sz|$f" ;; esac; done; fi`
    );
    if (r.errno !== 0 || !r.stdout.trim()) return [];
    return r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
      const idx = line.indexOf('|');
      return { name: line.slice(idx + 1).replace(/\.json$/i, ''), bytes: Number(line.slice(0, idx)) || 0, mtime: 0 };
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

  getBox4Extra(): Promise<Box4ExtraInfo> { return ksuGetBox4Extra(this.box4Ctx()); }
  fixBox4Cgnat() { return ksuFixBox4Cgnat(this.box4Ctx()); }
  updateBox4Settings(patch: Record<string, string | number | boolean>) { return ksuUpdateBox4Settings(this.box4Ctx(), patch); }
  controlService(action: 'start' | 'stop' | 'restart' | 'status' | 'recover', configFile = 'config.json'): Promise<ServiceResult> {
    return ksuControlService(this.box4Ctx(), action, configFile);
  }
  readLogs(rel?: string, tail = 150): Promise<LogResult> { return ksuReadLogs(this.box4Ctx(), rel, tail); }
}
