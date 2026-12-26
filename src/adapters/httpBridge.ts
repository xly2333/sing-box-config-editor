import { normalizeUtf8Lf } from '../core/jsonc';
import type {
  ActivateOptions, ActivateResult, SubscriptionOptions, WriteOptions,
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

export async function primedOrNull<T>(pending: Promise<T>, ms = 8000): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending.catch(() => null),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function post(data: { expectedWorkDir?: string } & Record<string, unknown>): RequestInit {
  const dir = data.expectedWorkDir;
  // Fetch header values must be ByteStrings. The body always carries the original path.
  return {
    method: 'POST',
    headers: dir === undefined ? {} : { 'X-SB-WorkDir': /[^\x20-\x7e]/.test(dir) ? encodeURIComponent(dir) : dir },
    body: JSON.stringify(data)
  };
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), url.startsWith('/api/fs/read?') ? 8000 : 60000);
  try {
    const res = await fetch(url, {
      ...init, signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }
    });
    const data = await res.json().catch(() => null);
    const validation = res.status === 422 && ['/api/fs/write', '/api/profiles/activate', '/api/sub/fetch'].includes(url);
    if (validation || (res.status === 409 && url === '/api/profiles/activate' && data?.needsConfirm === true)) {
      // Keep check/confirmation details while treating the HTTP failure as authoritative.
      return { ...data, ok: false, error: data?.error || `HTTP ${res.status}` } as T;
    }
    if (!res.ok) {
      throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('服务返回了无效的 JSON 响应');
    return data as T;
  } finally {
    clearTimeout(timer);
  }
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
  private generation = 0;
  private primedEnv: EnvInfo | null;
  private primedRead: { rel: string; pending: Promise<any> } | null;

  constructor(primedEnv?: EnvInfo, primedRead?: { rel: string; pending: Promise<any> }) {
    this.primedEnv = primedEnv ?? null;
    this.primedRead = primedRead ?? null;
    void primedRead?.pending.catch(() => null);
  }

  async getEnv(): Promise<EnvInfo> {
    const primed = this.primedEnv;
    if (primed) { this.primedEnv = null; return primed; }
    return reqJson<EnvInfo>('/api/env');
  }

  async setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }> {
    this.generation++;
    this.primedEnv = null;
    this.primedRead = null;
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
    const generation = this.generation;
    const primed = this.primedRead;
    if (primed && primed.rel === rel) {
      this.primedRead = null;
      const hit = await primedOrNull(primed.pending);
      if (generation !== this.generation) throw new Error('工作目录已切换');
      if (hit && typeof hit.content === 'string') return hit;
    }
    const result = await reqJson<{ content: string; bytes: number; mtime: number }>(`/api/fs/read?rel=${encodeURIComponent(rel)}`);
    if (generation !== this.generation) throw new Error('工作目录已切换');
    if (typeof result.content !== 'string') throw new Error('文件响应缺少内容');
    return result;
  }

  async writeFile(
    rel: string,
    content: string,
    opts: WriteOptions = {}
  ): Promise<WriteResult> {
    const result = await reqJson<WriteResult>('/api/fs/write', post({ rel, content: normalizeUtf8Lf(content), ...opts }));
    return { ...result, rel: result.rel ?? rel };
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

  async fetchSubscription(opts: SubscriptionOptions): Promise<SubFetchResult> {
    return reqJsonSafe<SubFetchResult>('/api/sub/fetch', post({ ...opts }));
  }

  async listProfiles(): Promise<ProfileEntry[]> {
    const data = await reqJson<{ profiles: ProfileEntry[] }>('/api/profiles');
    return data.profiles || [];
  }

  async saveProfile(name: string, content: string): Promise<{ ok: boolean; name: string }> {
    return reqJson('/api/profiles/save', { method: 'POST', body: JSON.stringify({ name, content: normalizeUtf8Lf(content) }) });
  }

  async activateProfile(name: string, targetConfig = 'config.json', opts: ActivateOptions = {}): Promise<ActivateResult> {
    const result = await reqJsonSafe<ActivateResult>('/api/profiles/activate', post({ name, targetConfig, ...opts }));
    if (result.skipped === undefined && result.check?.skipped) return { ...result, skipped: true };
    return result;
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
