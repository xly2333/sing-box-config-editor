import type {
  BackupEntry,
  CheckResult,
  DirEntry,
  EnvInfo,
  LogResult,
  PlatformBridge,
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
      { "server": "fakeip" }
    ],
    "final": "alidns-quic",
    "optimistic": { "enabled": true, "timeout": "1h0m0s" }
  },
  "inbounds": [
    { "type": "tproxy", "tag": "tproxy-in", "listen": "::", "listen_port": 9898 }
  ],
  "outbounds": [
    { "type": "selector", "tag": "📦 sing-box", "outbounds": ["direct"] },
    { "type": "direct", "tag": "direct" }
  ],
  "providers": [],
  "route": {
    "rules": [
      { "action": "sniff" },
      { "rule_set": ["proxy"], "outbound": "📦 sing-box" },
      { "rule_set": ["direct"], "outbound": "direct" }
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

  importFile(rel: string, content: string) {
    this.files.set(rel.replace(/^\.\//, ''), content);
  }

  async getEnv(): Promise<EnvInfo> {
    return {
      adapter: 'offline',
      platform: 'browser-offline',
      workDir: '浏览器离线工作区（可导入/导出本地文件）',
      binPath: null,
      coreVersion: '离线模式（无本地内核）',
      running: false,
      box4: null
    };
  }

  async setWorkDir(workDir: string) {
    return { ok: true, workDir };
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const prefix = rel === '.' ? '' : `${rel.replace(/^\.\//, '').replace(/\/+$/, '')}/`;
    const entries: DirEntry[] = [];
    for (const [k, v] of this.files.entries()) {
      if (k.startsWith(prefix)) {
        const rest = k.slice(prefix.length);
        if (!rest.includes('/')) {
          entries.push({ name: rest, type: 'file', bytes: v.length, mtime: Date.now() });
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
    this.files.set(key, content);
    return { ok: true, rel: key, backupName };
  }

  async checkConfig(): Promise<CheckResult> {
    return { ok: true, skipped: true, output: '离线模式下仅进行前端语法与逻辑体检（无 sing-box 二进制）。' };
  }

  async listBackups(): Promise<BackupEntry[]> {
    return this.backups.map((b) => ({ name: b.name, bytes: b.content.length, mtime: b.mtime }));
  }

  async readBackup(name: string): Promise<string> {
    const hit = this.backups.find((b) => b.name === name);
    if (!hit) throw new Error('备份不存在');
    return hit.content;
  }

  async controlService(_action: ServiceAction): Promise<ServiceResult> {
    return { ok: false, message: '纯浏览器离线模式不支持直接启停服务，请导出配置后使用。' };
  }

  async readLogs(): Promise<LogResult> {
    return { file: null, available: [], content: '' };
  }
}
