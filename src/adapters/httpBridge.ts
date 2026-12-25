import { normalizeUtf8Lf } from '../core/jsonc';
import type {
  BackupEntry,
  Box4ExtraInfo,
  ProfileEntry,
  SubFetchResult,
  CheckResult,
  DirEntry,
  EnvInfo,
  LogResult,
  PlatformBridge,
  ServiceAction,
  ServiceResult,
  WriteResult
} from '../core/types';

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 422) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data as T;
}

async function reqJsonSafe<T extends { ok?: boolean; error?: string }>(url: string, init?: RequestInit): Promise<T> {
  try {
    return await reqJson<T>(url, init);
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) } as T;
  }
}

export class HttpBridge implements PlatformBridge {
  readonly kind = 'http' as const;
  private primedEnv: EnvInfo | null;
  private primedRead: { rel: string; pending: Promise<any> } | null;

  constructor(primedEnv?: EnvInfo, primedRead?: { rel: string; pending: Promise<any> }) {
    this.primedEnv = primedEnv ?? null;
    this.primedRead = primedRead ?? null;
  }

  async getEnv(): Promise<EnvInfo> {
    const primed = this.primedEnv;
    if (primed) { this.primedEnv = null; return primed; }
    return reqJson<EnvInfo>('/api/env');
  }

  async setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }> {
    return reqJson('/api/env/workdir', { method: 'POST', body: JSON.stringify({ workDir }) });
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const data = await reqJson<{ entries: DirEntry[] }>(`/api/fs/list?rel=${encodeURIComponent(rel)}`);
    return data.entries || [];
  }

  async listConfigFiles(): Promise<string[]> {
    try {
      const data = await reqJson<{ files: string[] }>('/api/fs/configs');
      return Array.isArray(data.files) && data.files.length > 0 ? data.files : ['config.json'];
    } catch {
      return ['config.json'];
    }
  }

  async readFile(rel: string): Promise<{ content: string; bytes: number; mtime: number }> {
    const primed = this.primedRead;
    if (primed && primed.rel === rel) {
      this.primedRead = null;
      const hit = await primed.pending;
      if (hit && typeof hit.content === 'string') return hit;
    }
    return reqJson(`/api/fs/read?rel=${encodeURIComponent(rel)}`);
  }

  async writeFile(
    rel: string,
    content: string,
    opts: { backup?: boolean; checkBeforeWrite?: boolean } = {}
  ): Promise<WriteResult> {
    return reqJson<WriteResult>('/api/fs/write', {
      method: 'POST',
      body: JSON.stringify({ rel, content: normalizeUtf8Lf(content), ...opts })
    });
  }

  async checkConfig(content: string): Promise<CheckResult> {
    return reqJson<CheckResult>('/api/core/check', {
      method: 'POST',
      body: JSON.stringify({ content: normalizeUtf8Lf(content) })
    });
  }

  async listBackups(): Promise<BackupEntry[]> {
    const data = await reqJson<{ backups: BackupEntry[] }>('/api/backups');
    return data.backups || [];
  }

  async readBackup(name: string): Promise<string> {
    const data = await reqJson<{ content: string }>(`/api/backups/read?name=${encodeURIComponent(name)}`);
    return data.content;
  }

  async controlService(action: ServiceAction, configFile?: string): Promise<ServiceResult> {
    return reqJson<ServiceResult>('/api/service', {
      method: 'POST',
      body: JSON.stringify({ action, configFile })
    });
  }

  async readLogs(rel?: string, tail = 150): Promise<LogResult> {
    const q = new URLSearchParams({ tail: String(tail) });
    if (rel) q.set('rel', rel);
    return reqJson<LogResult>(`/api/logs?${q.toString()}`);
  }

  async fetchSubscription(opts: { url: string; savePath?: string; tag?: string; proxyUrl?: string }): Promise<SubFetchResult> {
    return reqJsonSafe<SubFetchResult>('/api/sub/fetch', { method: 'POST', body: JSON.stringify(opts) });
  }

  async listProfiles(): Promise<ProfileEntry[]> {
    const data = await reqJson<{ profiles: ProfileEntry[] }>('/api/profiles');
    return data.profiles || [];
  }

  async saveProfile(name: string, content: string): Promise<{ ok: boolean; name: string }> {
    return reqJson('/api/profiles/save', { method: 'POST', body: JSON.stringify({ name, content: normalizeUtf8Lf(content) }) });
  }

  async activateProfile(name: string, targetConfig = 'config.json'): Promise<{ ok: boolean; name?: string; content?: string; check?: CheckResult; error?: string }> {
    return reqJsonSafe('/api/profiles/activate', { method: 'POST', body: JSON.stringify({ name, targetConfig }) });
  }

  async deleteProfile(name: string): Promise<{ ok: boolean }> {
    return reqJson('/api/profiles/delete', { method: 'POST', body: JSON.stringify({ name }) });
  }

  async renameProfile(from: string, to: string): Promise<{ ok: boolean; name: string }> {
    return reqJson('/api/profiles/rename', { method: 'POST', body: JSON.stringify({ from, to }) });
  }

  async getBox4Extra(): Promise<Box4ExtraInfo> {
    return reqJson<Box4ExtraInfo>('/api/box4/extra');
  }

  async fixBox4Cgnat(): Promise<{ ok: boolean; message?: string; error?: string }> {
    return reqJsonSafe('/api/box4/fix-cgnat', { method: 'POST', body: '{}' });
  }

  async updateBox4Settings(patch: Record<string, string | number | boolean>): Promise<{ ok: boolean; message?: string; error?: string }> {
    return reqJsonSafe('/api/box4/update', { method: 'POST', body: JSON.stringify(patch) });
  }
}
