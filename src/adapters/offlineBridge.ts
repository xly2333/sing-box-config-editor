import { normalizeUtf8Lf } from '../core/jsonc';
import { CGNAT8_RE } from './bridge';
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

  importWorkspaceBundle(bundle: Record<string, string>, box4?: Box4ConfigInfo | null) {
    this.files.clear();
    this.backups = [];
    for (const [k, v] of Object.entries(bundle)) {
      const rel = k.replace(/^\.\//, '');
      if (rel.startsWith('.editor-backups/') && rel.endsWith('.bak')) {
        const name = rel.slice('.editor-backups/'.length);
        this.backups.push({ name, content: v, mtime: Date.now() });
      } else {
        this.files.set(rel, v);
      }
    }
    if (!this.files.has('config.json')) {
      const first = Array.from(this.files.keys())[0];
      if (first) this.files.set('config.json', this.files.get(first)!);
    }
    for (const tag of ['proxy', 'direct', 'block']) {
      if (!this.files.has(`source/${tag}.json`)) {
        this.files.set(`source/${tag}.json`, JSON.stringify({ version: 1, rules: [] }, null, 2));
      }
    }
    this.virtualBox4 = box4 ?? null;
  }

  async getEnv(): Promise<EnvInfo> {
    return {
      adapter: 'offline',
      platform: 'browser-offline',
      workDir: '浏览器离线工作区（支持导入 config.json / Clash YAML / Xray / box.zip）',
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
    const out: string[] = [];
    for (const k of this.files.keys()) {
      if (!k.includes('/') && !k.startsWith('.')) out.push(k);
    }
    out.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
    return out.length ? out : ['config.json'];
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

  async writeFile(rel: string, content: string, opts?: { backup?: boolean }): Promise<WriteResult> {
    const key = rel.replace(/^\.\//, '');
    let backupName: string | null = null;
    if (opts?.backup !== false && this.files.has(key)) {
      backupName = `${key.replace(/\//g, '_')}.${Date.now()}.bak`;
      this.backups.unshift({ name: backupName, content: this.files.get(key)!, mtime: Date.now() });
      this.backups = this.backups.slice(0, 20);
    }
    this.files.set(key, normalizeUtf8Lf(content));
    return { ok: true, rel: key, backupName };
  }

  async checkConfig(): Promise<CheckResult> {
    return { ok: true, skipped: true, output: '离线模式下已完成前端 JSONC 语法与深度逻辑体检（无本地 sing-box 二进制）。' };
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

  async saveProfile(name: string, content: string) {
    const nm = name.trim().replace(/\.json$/i, '');
    this.profiles.set(nm, { content: normalizeUtf8Lf(content), mtime: Date.now() });
    return { ok: true, name: nm };
  }

  async activateProfile(name: string, targetConfig = 'config.json') {
    const hit = this.profiles.get(name);
    if (!hit) return { ok: false, error: '方案不存在' };
    await this.writeFile(targetConfig, hit.content, { backup: true });
    return { ok: true, name, content: hit.content };
  }

  async deleteProfile(name: string) {
    this.profiles.delete(name);
    return { ok: true };
  }

  async renameProfile(from: string, to: string) {
    const hit = this.profiles.get(from);
    if (!hit) throw new Error('原方案不存在');
    const cleanTo = to.trim().replace(/\.json$/i, '');
    this.profiles.delete(from);
    this.profiles.set(cleanTo, hit);
    return { ok: true, name: cleanTo };
  }

  async getBox4Extra(): Promise<Box4ExtraInfo> {
    if (!this.virtualBox4) return { available: false };
    const raw = this.virtualBox4.raw || {};
    const v4 = raw.BYPASS_IPv4_LIST || raw.BYPASS_IPV4 || '';
    return {
      available: true,
      tproxyConf: this.virtualBox4.configFile,
      hasTailscaleCgnatIssue: CGNAT8_RE.test(v4),
      bypassIpv4: v4,
      blockQuic: raw.BLOCK_QUIC === '1',
      perfMode: raw.PERFORMANCE_MODE === '1',
      proxyMode: this.virtualBox4.rawProxyModeNum ?? 0,
      proxyIpv6: raw.PROXY_IPV6 !== undefined ? Number(raw.PROXY_IPV6) : 0,
      appProxyEnable: raw.APP_PROXY_ENABLE === '1',
      appProxyMode: raw.APP_PROXY_MODE || 'blacklist',
      bypassAppsList: raw.BYPASS_APPS_LIST || '',
      proxyAppsList: raw.PROXY_APPS_LIST || ''
    };
  }

  async fixBox4Cgnat() {
    if (!this.virtualBox4) return { ok: false, error: '当前无虚拟 box4 环境' };
    const raw = this.virtualBox4.raw;
    const key = raw.BYPASS_IPv4_LIST !== undefined ? 'BYPASS_IPv4_LIST' : raw.BYPASS_IPV4 !== undefined ? 'BYPASS_IPV4' : 'BYPASS_IPv4_LIST';
    raw[key] = (raw[key] || '').replace(CGNAT8_RE, '$1100.0.0.0/10 100.128.0.0/9$2');
    return { ok: true, message: '已在离线虚拟环境中拆分 100.0.0.0/8' };
  }

  async updateBox4Settings(patch: Record<string, string | number | boolean>) {
    if (!this.virtualBox4) return { ok: false, error: '当前无虚拟 box4 环境' };
    for (const [k, v] of Object.entries(patch)) {
      this.virtualBox4.raw[k] = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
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
