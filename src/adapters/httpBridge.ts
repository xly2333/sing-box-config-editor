import type {
  BackupEntry,
  CheckResult,
  DirEntry,
  EnvInfo,
  LogResult,
  PlatformBridge,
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

export class HttpBridge implements PlatformBridge {
  readonly kind = 'http' as const;

  async getEnv(): Promise<EnvInfo> {
    return reqJson<EnvInfo>('/api/env');
  }

  async setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }> {
    return reqJson('/api/env/workdir', { method: 'POST', body: JSON.stringify({ workDir }) });
  }

  async listDir(rel = '.'): Promise<DirEntry[]> {
    const data = await reqJson<{ entries: DirEntry[] }>(`/api/fs/list?rel=${encodeURIComponent(rel)}`);
    return data.entries || [];
  }

  async readFile(rel: string): Promise<{ content: string; bytes: number; mtime: number }> {
    return reqJson(`/api/fs/read?rel=${encodeURIComponent(rel)}`);
  }

  async writeFile(
    rel: string,
    content: string,
    opts: { backup?: boolean; checkBeforeWrite?: boolean } = {}
  ): Promise<WriteResult> {
    return reqJson<WriteResult>('/api/fs/write', {
      method: 'POST',
      body: JSON.stringify({ rel, content, ...opts })
    });
  }

  async checkConfig(content: string): Promise<CheckResult> {
    return reqJson<CheckResult>('/api/core/check', {
      method: 'POST',
      body: JSON.stringify({ content })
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

  async controlService(action: 'start' | 'stop' | 'restart' | 'status'): Promise<ServiceResult> {
    return reqJson<ServiceResult>('/api/service', {
      method: 'POST',
      body: JSON.stringify({ action })
    });
  }

  async readLogs(rel?: string, tail = 150): Promise<LogResult> {
    const q = new URLSearchParams({ tail: String(tail) });
    if (rel) q.set('rel', rel);
    return reqJson<LogResult>(`/api/logs?${q.toString()}`);
  }
}
