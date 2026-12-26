import { normalizeUtf8Lf } from '../core/jsonc';
import { configObject, configPaths, requirePrimary } from './workspaceConfig';
import { CGNAT8_RE, cleanProfileName, splitCgnat, parseBool, timestamp, bypassKeys, validateBox4Setting } from './ksuShell';

const WORK_DIR = '浏览器离线工作区（支持导入 config.json / Clash YAML / Xray / box.zip）';
import type {
  ActivateOptions, ActivateResult, WriteOptions,
  BackupEntry,
  Box4ConfigInfo,
  Box4ExtraInfo,
  CheckResult,
  DirEntry,
  EnvInfo,
  LogResult,
  PlatformBridge,
  ProfileEntry,
  ServiceAction,
  ServiceResult,
  WriteResult
} from '../core/types';

const SAMPLE_CONFIG = `{
  "$schema": "https://sing-box.sagernet.org/schema.json",
  "log": { "level": "error", "timestamp": true },
  "experimental": {
    "urltest_unified_delay": true,
    "cache_file": { "enabled": true, "path": "cache.db", "store_fakeip": true, "store_dns": true },
    "clash_api": { "default_mode": "Rule", "external_controller": "127.0.0.1:9090", "external_ui": "zashboard" }
  },
  "dns": {
    "strategy": "prefer_ipv4",
    "servers": [
      { "type": "quic", "tag": "alidns-quic", "server": "223.5.5.5" },
      { "type": "fakeip", "tag": "fakeip", "inet4_range": "198.18.0.0/15" }
    ],
    "rules": [
      { "rule_set": ["direct"], "server": "alidns-quic" },
      { "query_type": ["AAAA"], "action": "predefined", "rcode": "NOERROR" },
      { "server": "fakeip" }
    ],
    "final": "alidns-quic",
    "optimistic": { "enabled": true, "timeout": "1h0m0s" }
  },
  "inbounds": [
    { "type": "ebpf", "tag": "ebpf-in" }
  ],
  "outbounds": [
    { "type": "selector", "tag": "📦 sing-box", "outbounds": ["direct"] },
    { "type": "direct", "tag": "direct" }
  ],
  "providers": [],
  "route": {
    "rules": [
      { "action": "sniff", "timeout": "300ms" },
      { "protocol": "dns", "action": "hijack-dns" },
      { "rule_set": ["proxy"], "outbound": "📦 sing-box" },
      { "rule_set": ["direct"], "outbound": "direct" },
      { "ip_cidr": ["198.18.0.0/15"], "outbound": "📦 sing-box" }
    ],
    "rule_set": [
      { "type": "local", "tag": ["block", "direct", "proxy"], "format": "source", "path": "./source/{tag}.json" }
    ],
    "final": "📦 sing-box",
    "find_process": false
  }
}`;

export class OfflineBridge implements PlatformBridge {
  readonly kind = 'offline' as const;
  private files = new Map<string, string>([
    ['config.json', SAMPLE_CONFIG],
    ['source/proxy.json', JSON.stringify({ version: 1, rules: [] }, null, 2)],
    ['source/direct.json', JSON.stringify({ version: 1, rules: [] }, null, 2)],
    ['source/block.json', JSON.stringify({ version: 1, rules: [] }, null, 2)],
    ['source/R2.json', JSON.stringify({ outbounds: [] }, null, 2)]
  ]);
  private backups: Array<{ name: string; content: string; mtime: number }> = [];
  private profiles = new Map<string, { content: string; mtime: number }>();
  private virtualBox4: Box4ConfigInfo | null = null;

  importWorkspaceBundle(bundle: Record<string, string>, box4?: Box4ConfigInfo | null, primaryConfig?: string) {
    const files = new Map<string, string>();
    const backups: typeof this.backups = [];
    const seen = new Set<string>();
    for (const [k, v] of Object.entries(bundle)) {
      const rel = k.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
      if (!rel || rel.startsWith('/') || rel.split('/').some(p => !p || p === '.' || p === '..') || seen.has(rel)) throw new Error('非法或重复的工作区路径');
      seen.add(rel);
      if (rel.startsWith('.editor-backups/') && rel.endsWith('.bak')) {
        backups.push({ name: rel.slice('.editor-backups/'.length), content: v, mtime: Date.now() });
      } else {
        files.set(rel, normalizeUtf8Lf(v));
      }
    }
    const primary = primaryConfig ?? configPaths(files.keys())[0];
    if (!primary || !files.has(primary)) throw new Error('工作区缺少主配置');
    requirePrimary(files.get(primary)!, primary);
    // Commit only after validating every path, backup and the selected primary.
    this.files = files;
    this.backups = backups;
    this.virtualBox4 = box4 ?? null;
  }

  async getEnv(): Promise<EnvInfo> {
    return {
      adapter: 'offline',
      platform: 'browser-offline',
      workDir: WORK_DIR,
      configFiles: await this.listConfigFiles(),
      binPath: null,
      coreVersion: '离线模式（无本地内核）',
      running: false,
      box4: this.virtualBox4
    };
  }

  async setWorkDir(workDir: string) {
    return { ok: true, workDir };
  }

  async listConfigFiles(): Promise<string[]> {
    return configPaths(this.files.keys());
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const prefix = rel === '.' ? '' : `${rel.replace(/^\.\//, '').replace(/\/+$/, '')}/`;
    const entries: DirEntry[] = [];
    const seenDirs = new Set<string>();
    for (const [k, v] of this.files.entries()) {
      if (k.startsWith(prefix)) {
        const rest = k.slice(prefix.length);
        if (!rest.includes('/')) {
          entries.push({ name: rest, type: 'file', bytes: v.length, mtime: Date.now() });
        } else {
          const d = rest.split('/')[0];
          if (!seenDirs.has(d)) {
            seenDirs.add(d);
            entries.push({ name: d, type: 'directory', bytes: 0, mtime: Date.now() });
          }
        }
      }
    }
    return entries;
  }

  async readFile(rel: string) {
    const key = rel.replace(/^\.\//, '');
    const c = this.files.get(key);
    if (c === undefined) throw new Error(`文件不存在: ${rel}`);
    return { content: c, bytes: c.length, mtime: Date.now() };
  }

  async writeFile(rel: string, content: string, opts?: WriteOptions): Promise<WriteResult> {
    if (opts?.expectedWorkDir !== undefined && opts.expectedWorkDir !== WORK_DIR) throw new Error('工作目录已切换');
    if (opts?.checkBeforeWrite) {
      const files = this.files;
      const check = await this.checkConfig(content);
      if (files !== this.files) return { ok: false, rel, error: '工作区已切换，已取消写入' };
      if (!check.ok) return { ok: false, rel, check, error: check.output };
    }
    const key = rel.replace(/^\.\//, '');
    let backupName: string | null = null;
    if (opts?.backup !== false && this.files.has(key)) {
      backupName = `${key.replace(/\//g, '_')}.${timestamp()}.bak`;
      this.backups.unshift({ name: backupName, content: this.files.get(key)!, mtime: Date.now() });
      this.backups = this.backups.slice(0, 20);
    }
    this.files.set(key, normalizeUtf8Lf(content));
    return { ok: true, rel: key, backupName };
  }

  async checkConfig(content: string): Promise<CheckResult> {
    try {
      configObject(content);
      return { ok: true, skipped: true, output: 'JSONC 语法和顶层对象校验通过，离线模式未执行内核检查。' };
    } catch (e: any) {
      return { ok: false, skipped: true, output: e.message };
    }
  }

  async listBackups(): Promise<BackupEntry[]> {
    return this.backups.map((b) => ({ name: b.name, bytes: b.content.length, mtime: b.mtime }));
  }

  async readBackup(name: string): Promise<string> {
    const hit = this.backups.find((b) => b.name === name);
    if (!hit) throw new Error('备份不存在');
    return hit.content;
  }

  async listProfiles(): Promise<ProfileEntry[]> {
    return Array.from(this.profiles.entries()).map(([name, p]) => ({ name, bytes: p.content.length, mtime: p.mtime }));
  }

  async saveProfile(name: string, content: string, options?: { createOnly?: boolean }) {
    const nm = cleanProfileName(name);
    if (!nm) throw new Error('方案名称不能为空');
    configObject(content);
    if (options?.createOnly && this.profiles.has(nm)) {
      throw Object.assign(new Error('方案名已存在'), { code: 'PROFILE_EXISTS' });
    }
    this.profiles.set(nm, { content: normalizeUtf8Lf(content), mtime: Date.now() });
    return { ok: true, name: nm };
  }

  async activateProfile(name: string, targetConfig = 'config.json', opts: ActivateOptions = {}): Promise<ActivateResult> {
    const hit = this.profiles.get(cleanProfileName(name));
    if (!hit) return { ok: false, error: '方案不存在' };
    const files = this.files;
    const check = await this.checkConfig(hit.content);
    if (files !== this.files) return { ok: false, error: '工作区已切换，已取消方案激活' };
    if (!check.ok) return { ok: false, skipped: true, error: check.output, check };
    if (!opts.forceSkipCheck) {
      return { ok: false, skipped: true, needsConfirm: true, check, error: '离线模式未执行内核检查，需确认后激活' };
    }
    await this.writeFile(targetConfig?.trim() || 'config.json', hit.content, { backup: true, expectedWorkDir: opts.expectedWorkDir });
    return { ok: true, name, content: hit.content, check, skipped: true };
  }

  async deleteProfile(name: string) {
    if (!this.profiles.delete(cleanProfileName(name))) throw new Error('方案不存在');
    return { ok: true };
  }

  async renameProfile(from: string, to: string) {
    from = cleanProfileName(from);
    const hit = this.profiles.get(from);
    if (!hit) throw new Error('原方案不存在');
    const cleanTo = cleanProfileName(to);
    if (!cleanTo) throw new Error('方案名称不能为空');
    if (from === cleanTo) return { ok: true, name: cleanTo };
    if (this.profiles.has(cleanTo)) throw new Error('目标方案已存在');
    this.profiles.delete(from);
    this.profiles.set(cleanTo, hit);
    return { ok: true, name: cleanTo };
  }

  async getBox4Extra(): Promise<Box4ExtraInfo> {
    if (!this.virtualBox4) return { available: false };
    const raw = this.virtualBox4.raw || {};
    const v4 = bypassKeys.map(k => raw[k]).filter(Boolean).join(' ');
    return {
      available: true,
      tproxyConf: this.virtualBox4.configFile,
      hasTailscaleCgnatIssue: CGNAT8_RE.test(v4),
      bypassIpv4: v4,
      blockQuic: parseBool(raw.BLOCK_QUIC) === true,
      perfMode: parseBool(raw.PERFORMANCE_MODE) === true,
      proxyMode: this.virtualBox4.rawProxyModeNum ?? 0,
      proxyIpv6: Number(parseBool(raw.PROXY_IPV6)),
      appProxyEnable: parseBool(raw.APP_PROXY_ENABLE) === true,
      appProxyMode: raw.APP_PROXY_MODE || 'blacklist',
      bypassAppsList: raw.BYPASS_APPS_LIST || '',
      proxyAppsList: raw.PROXY_APPS_LIST || ''
    };
  }

  async fixBox4Cgnat() {
    if (!this.virtualBox4) return { ok: false, error: '当前无虚拟 box4 环境' };
    const raw = this.virtualBox4.raw;
    const keys = bypassKeys.filter(k => CGNAT8_RE.test(raw[k] || ''));
    if (!keys.length) return { ok: true, message: '未检测到需要拆分的网段' };
    for (const key of keys) raw[key] = splitCgnat(raw[key]);
    return { ok: true, message: '已在离线虚拟环境中拆分 100.0.0.0/8' };
  }

  async updateBox4Settings(patch: Record<string, string | number | boolean>) {
    if (!this.virtualBox4) return { ok: false, error: '当前无虚拟 box4 环境' };
    const changes = Object.entries(patch).map(([k, v]) => [k, validateBox4Setting(k, v).replace(/^['"]|['"]$/g, '')]);
    for (const [k, v] of changes) {
      this.virtualBox4.raw[k] = v;
      if (k === 'PROXY_MODE') {
        const n = Number(v);
        this.virtualBox4.rawProxyModeNum = n;
        this.virtualBox4.proxyMethod = n === 3 ? 'CORE' : n === 2 ? 'REDIRECT' : 'TPROXY';
      }
      if (k === 'PROXY_IPV6') {
        this.virtualBox4.ipv6 = Number(v) === 1;
      }
    }
    return { ok: true, message: '已更新离线虚拟 box4 参数' };
  }

  async controlService(_action: ServiceAction): Promise<ServiceResult> {
    return { ok: false, message: '纯浏览器离线模式不支持直接启停服务，请导出配置后使用。' };
  }

  async readLogs(): Promise<LogResult> {
    return { file: null, available: [], content: '' };
  }
}
