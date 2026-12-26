import { normalizeUtf8Lf } from '../core/jsonc';
import { configObject, configPaths } from './workspaceConfig';
import { fetchKsuSubscription, relativePath } from './ksuSubscription';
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
  backupFile, base64ToUtf8,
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
  SubscriptionOptions, ActivateOptions, ActivateResult, WriteOptions,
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
    this.boxRoot = this.workDir.endsWith('/sing-box') ? this.workDir.slice(0, -'/sing-box'.length) : this.workDir;
    this.binPath = `${this.boxRoot}/bin/sing-box`;
  }

  private assertDir(expected?: string) {
    if (expected !== undefined && this.workDir !== expected) throw new Error('工作目录已切换，已取消操作');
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
    return `${this.workDir}/${relativePath(rel)}`;
  }

  private async rejectLinks(rel: string) {
    let path = this.workDir;
    const checks = relativePath(rel).split('/').map(p => {
      path += '/' + p;
      return `if [ -L ${sq(path)} ]; then exit 1; fi`;
    });
    const r = await ksuExec(checks.join('; '));
    if (r.errno !== 0) throw new Error('目标路径包含符号链接或不可访问');
  }

  private async readAbsFile(absPath: string): Promise<string | null> {
    const path = sq(absPath);
    const r = await ksuExec(`if [ -f ${path} ]; then base64 ${path}; elif [ -e ${path} ]; then exit 1; else exit 44; fi`);
    if (r.errno === 44) return null;
    if (r.errno !== 0) throw new Error(r.stderr || '读取文件失败');
    return base64ToUtf8(r.stdout);
  }

  private async writeAbsFileAtomic(absPath: string, content: string, createOnly = false): Promise<void> {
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
      // Hard-link publication cannot overwrite a profile created after the list was read.
      const publish = createOnly
        ? `{ ln -T ${sq(tmpOut)} ${sq(absPath)} || { if [ -e ${sq(absPath)} ] || [ -L ${sq(absPath)} ]; then exit 73; fi; exit 1; }; }`
        : `mv -f ${sq(tmpOut)} ${sq(absPath)}`;
      const dec = await ksuExec(
        `base64 -d ${sq(tmpB64)} > ${sq(tmpOut)} && { if [ -f ${sq(absPath)} ]; then chown --reference=${sq(absPath)} ${sq(tmpOut)} 2>/dev/null || true; chmod --reference=${sq(absPath)} ${sq(tmpOut)} 2>/dev/null || chmod 0644 ${sq(tmpOut)}; else chmod 0644 ${sq(tmpOut)}; fi; } && ${publish} && rm -f ${sq(tmpB64)} ${sq(tmpOut)}`
      );
      if (createOnly && dec.errno === 73) throw Object.assign(new Error('方案名已存在'), { code: 'PROFILE_EXISTS' });
      if (dec.errno !== 0) throw new Error(dec.stderr || 'Base64 解码或替换文件失败');
    } catch (e) {
      await ksuExec(`rm -f ${sq(tmpB64)} ${sq(tmpOut)}`).catch(() => {});
      throw e;
    }
  }

  async listConfigFiles(): Promise<string[]> {
    const entries = await this.listDir('.');
    const files = entries.filter((e) => e.type === 'file').map((e) => e.name);
    for (const sub of ['configs', 'confdir']) {
      if (entries.some((e) => e.type === 'directory' && e.name === sub)) {
        const subEntries = await this.listDir(sub);
        for (const se of subEntries) {
          if (se.type === 'file') files.push(`${sub}/${se.name}`);
        }
      }
    }
    const found = configPaths(files);
    return found.length ? found : ['config.json'];
  }

  private async probePaths(dir: string) {
    // A suite can store its config in sing-box/, a custom subdirectory, or
    // directly under the suite root. Do not inherit paths from the previous suite.
    const parent = dir.slice(0, dir.lastIndexOf('/'));
    const roots = dir.endsWith('/sing-box') ? [parent, dir] : [dir, parent];
    let box4 = null, root = '';
    for (const candidate of roots) {
      if (!candidate) continue;
      box4 = await ksuDetectBox4({ ...this.box4Ctx(), workDir: dir, boxRoot: candidate });
      if (box4) { root = candidate; break; }
    }
    const name = box4?.binName || 'sing-box';
    if (!/^[a-zA-Z0-9_][\w.-]*$/.test(name)) throw new Error('无效的内核名称');
    const binRoot = root || (dir.endsWith('/sing-box') && parent) || dir;
    const preferred = `${binRoot}/bin/${name}`;
    const fallback = `${dir}/${name}`;
    const bin = await ksuExec(`if [ -x ${sq(preferred)} ]; then echo 1; elif [ -x ${sq(fallback)} ]; then echo 2; else echo 0; fi`);
    if (bin.errno !== 0) throw new Error('探测内核路径失败');
    const resolved = bin.stdout.trim() === '1' ? preferred : bin.stdout.trim() === '2' ? fallback : null;
    return { root, box4, name, resolved, preferred };
  }

  async getEnv(): Promise<EnvInfo> {
    const dir = this.workDir;
    const [paths, configFiles] = await Promise.all([this.probePaths(dir), this.listConfigFiles()]);
    const { root, box4, name, resolved, preferred } = paths;
    const [ver, run] = await Promise.all([
      resolved ? ksuExec(`${sq(resolved)} version 2>/dev/null | head -n 1`) : null,
      ksuExec(`pidof ${sq(name)} >/dev/null 2>&1 && echo 1 || echo 0`)
    ]);
    this.assertDir(dir);
    this.boxRoot = root;
    this.binPath = resolved ?? preferred;
    return {
      adapter: 'ksu', platform: 'android-kernelsu', workDir: dir, configFiles,
      binPath: resolved, coreVersion: ver?.stdout.trim() || null, running: run.stdout.trim() === '1', box4
    };
  }

  async setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }> {
    let clean = workDir.trim().replace(/\/+$/, '');
    if (!clean.startsWith('/') || /[\0\r\n]/.test(clean) || clean.split('/').includes('..')) throw new Error('非法工作目录');
    const probe = await ksuExec(`if [ ! -f ${sq(clean + '/config.json')} ] && [ -f ${sq(clean + '/sing-box/config.json')} ]; then echo SUB; elif [ -d ${sq(clean)} ]; then echo OK; else echo NO; fi`);
    const flag = probe.stdout.trim();
    if (probe.errno !== 0 || !['SUB', 'OK'].includes(flag)) throw new Error(`无法访问目录: ${clean}`);
    if (flag === 'SUB') clean += '/sing-box';
    const { root, resolved, preferred } = await this.probePaths(clean);
    this.workDir = clean;
    this.boxRoot = root;
    this.binPath = resolved ?? preferred;
    try { localStorage.setItem('sbe_ksu_workdir', clean); } catch { /* storage unavailable */ }
    return { ok: true, workDir: clean };
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const target = rel === '.' ? this.workDir : this.safeJoin(rel);
    const cmd = `if [ -d ${sq(target)} ]; then for f in ${sq(target)}/*; do [ -e "$f" ] || continue; name=$(basename "$f"); if [ -d "$f" ]; then t=directory; sz=0; else t=file; sz=$(wc -c < "$f" 2>/dev/null || echo 0); fi; echo "$t|$sz|$name"; done; fi`;
    const r = await ksuExec(cmd);
    if (r.errno !== 0) throw new Error(r.stderr || '读取目录失败');
    if (!r.stdout.trim()) return [];
    return r.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
      const [type, sz, ...rest] = line.split('|');
      return { name: rest.join('|'), type: type === 'directory' ? 'directory' : 'file', bytes: Number(sz) || 0, mtime: 0 };
    });
  }

  async readFile(rel: string): Promise<{ content: string; bytes: number; mtime: number }> {
    const dir = this.workDir;
    const abs = this.safeJoin(rel);
    await this.rejectLinks(rel);
    const content = await this.readAbsFile(abs);
    this.assertDir(dir);
    if (content === null) throw Object.assign(new Error(`文件不存在: ${abs}`), { code: 'ENOENT' });
    return { content, bytes: new TextEncoder().encode(content).length, mtime: Date.now() };
  }

  async checkConfig(content: string): Promise<CheckResult> {
    try { configObject(content); }
    catch (e: any) { return { ok: false, output: e.message }; }
    const { workDir, binPath } = this;
    const tmp = `${workDir}/.config.check.${timestamp()}.tmp.json`;
    const binExists = await ksuExec(`[ -x ${sq(this.binPath)} ] && echo 1 || echo 0`);
    if (binExists.stdout.trim() !== '1') {
      return { ok: false, skipped: true, output: `未找到可执行内核 ${this.binPath}，跳过预检。` };
    }
    try {
      await this.writeAbsFileAtomic(tmp, content);
      const r = await ksuExec(`${sq(binPath)} check -D ${sq(workDir)} -c ${sq(tmp)} --disable-color 2>&1`);
      const out = (r.stdout || r.stderr || '').trim();
      return { ok: r.errno === 0, output: out || (r.errno === 0 ? 'sing-box check 通过（0 错误）' : `exit ${r.errno}`) };
    } finally {
      await ksuExec(`rm -f ${sq(tmp)}`).catch(() => {});
    }
  }

  async writeFile(rel: string, content: string, opts: WriteOptions = {}): Promise<WriteResult> {
    const dir = this.workDir;
    this.assertDir(opts.expectedWorkDir);
    await this.rejectLinks(rel);
    this.assertDir(dir);
    const abs = this.safeJoin(rel);
    const relLow = rel.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    let checkResult: CheckResult | null = null;
    if (opts.checkBeforeWrite && !relLow.startsWith('source/') && !relLow.startsWith('ruleset/')) {
      checkResult = await this.checkConfig(content);
      if (!checkResult.ok && !checkResult.skipped) {
        return { ok: false, rel, error: 'sing-box check 未通过，已阻止写入', check: checkResult };
      }
    }
    this.assertDir(dir);
    const backupName = opts.backup === false ? null : await backupFile(abs, `${dir}/.editor-backups`, relativePath(rel));
    this.assertDir(dir);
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

  async fetchSubscription(opts: SubscriptionOptions): Promise<SubFetchResult> {
    this.assertDir(opts.expectedWorkDir);
    return fetchKsuSubscription(this, opts, this.workDir, this.boxRoot, p => this.readAbsFile(p));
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

  async saveProfile(name: string, content: string, options?: { createOnly?: boolean }): Promise<{ ok: boolean; name: string }> {
    const nm = cleanProfileName(name);
    if (!nm) throw new Error('方案名称不能为空');
    configObject(content);
    const dir = this.workDir;
    const rel = `.editor-profiles/${nm}.json`;
    await this.rejectLinks(rel);
    this.assertDir(dir);
    await this.writeAbsFileAtomic(`${dir}/${rel}`, content, options?.createOnly);
    return { ok: true, name: nm };
  }

  async activateProfile(name: string, targetConfig = 'config.json', opts: ActivateOptions = {}): Promise<ActivateResult> {
    const dir = this.workDir;
    this.assertDir(opts.expectedWorkDir);
    const nm = cleanProfileName(name);
    const content = nm ? await this.readAbsFile(`${dir}/.editor-profiles/${nm}.json`) : null;
    if (content === null) return { ok: false, error: '方案不存在' };
    this.assertDir(dir);
    try { configObject(content); }
    catch (e: any) { return { ok: false, error: e.message }; }
    const check = await this.checkConfig(content);
    if (check.skipped && !opts.forceSkipCheck) {
      return { ok: false, check, skipped: true, needsConfirm: true, error: '未执行内核检查，需确认后激活' };
    }
    if (!check.skipped && !check.ok) return { ok: false, check, error: '该方案未通过 sing-box check' };
    const w = await this.writeFile(targetConfig?.trim() || 'config.json', content, { backup: true, expectedWorkDir: dir });
    return { ok: w.ok, name: nm, content, check, skipped: check.skipped, error: w.error };
  }

  async deleteProfile(name: string): Promise<{ ok: boolean }> {
    const nm = cleanProfileName(name);
    if (!nm) throw new Error('方案不存在');
    const r = await ksuExec(`rm ${sq(`${this.workDir}/.editor-profiles/${nm}.json`)}`);
    if (r.errno !== 0) throw new Error(r.stderr || '删除方案失败');
    return { ok: true };
  }

  async renameProfile(from: string, to: string): Promise<{ ok: boolean; name: string }> {
    const f = cleanProfileName(from), t = cleanProfileName(to);
    if (!f || !t) throw new Error('名称不能为空');
    const src = sq(`${this.workDir}/.editor-profiles/${f}.json`);
    if (f === t) {
      if ((await ksuExec(`[ -f ${src} ]`)).errno !== 0) throw new Error('原方案不存在');
      return { ok: true, name: t };
    }
    const dst = sq(`${this.workDir}/.editor-profiles/${t}.json`);
    const r = await ksuExec(`[ -f ${src} ] || exit 44; if [ -e ${dst} ] || [ -L ${dst} ]; then exit 17; fi; mv -n ${src} ${dst} && [ ! -e ${src} ]`);
    if (r.errno === 17) throw new Error('目标方案已存在');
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
