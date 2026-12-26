import { normalizeUtf8Lf } from '../core/jsonc';
import { sameDirectory, WorkspaceMismatch } from '../core/workspaceRead';
import type {
  ActivateOptions, ActivateResult, SubscriptionOptions, WriteOptions,
  BackupEntry,
  Box4ExtraInfo,
  ProfileEntry,
  SubFetchResult,
  CheckResult,
  DirEntry,
  EnvInfo,
  FileReadResult,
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
    headers: dir === undefined || /[^\x20-\x7e]/.test(dir) ? {} : { 'X-SB-WorkDir': dir },
    body: JSON.stringify(data)
  };
}

export function isWorkspaceConflict(value: unknown) {
  const e = value as { code?: string; error?: string; message?: string };
  return e?.code === 'WORKSPACE_MISMATCH' || [e?.error, e?.message].some(
    text => typeof text === 'string' && /WORKSPACE_MISMATCH|workDir mismatch/i.test(text)
  );
}

async function scopedGet<T>(url: string, dir?: string) {
  const headers: Record<string, string> = {};
  if (dir) {
    if (/[^\x20-\x7e]/.test(dir)) url += (url.includes('?') ? '&' : '?') + 'expectedWorkDir=' + encodeURIComponent(dir);
    else headers['X-SB-WorkDir'] = dir;
  }
  const data = await reqJson<T & { workDir?: string }>(url, { headers });
  if (isWorkspaceConflict(data) || typeof data.workDir !== 'string' || !data.workDir.trim() ||
      (dir && !sameDirectory(data.workDir, dir))) throw new WorkspaceMismatch();
  return data;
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
    const consent = res.status === 409 && url === '/api/profiles/activate' && !isWorkspaceConflict(data) &&
      (data?.needsConfirm === true || data?.skipped === true || data?.check?.skipped === true);
    if (validation || consent) {
      // Keep check/confirmation details while treating the HTTP failure as authoritative.
      return { ...data, ok: false, error: data?.error || `HTTP ${res.status}` } as T;
    }
    if (!res.ok) {
      const message = data?.error || data?.message || `HTTP ${res.status}`;
      const code = isWorkspaceConflict(data) && !isWorkspaceConflict({ message }) ? 'WORKSPACE_MISMATCH' : data?.code;
      throw Object.assign(new Error(message), { status: res.status, code, workDir: data?.workDir });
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
    return { ok: false, error: e?.message || String(e), ...(e?.code && { code: e.code }) } as T;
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

  async setWorkDir(workDir: string, expectedWorkDir?: string): Promise<{ ok: boolean; workDir: string }> {
    this.generation++;
    this.primedEnv = null;
    this.primedRead = null;
    return reqJson('/api/env/workdir', post({ workDir, expectedWorkDir }));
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

  async readFile(rel: string): Promise<FileReadResult> {
    const generation = this.generation;
    const primed = this.primedRead;
    if (primed && primed.rel === rel) {
      this.primedRead = null;
      const hit = await primedOrNull(primed.pending);
      if (generation !== this.generation) throw new Error('工作目录已切换');
      if (hit && typeof hit.content === 'string') return hit;
    }
    const result = await reqJson<FileReadResult>(`/api/fs/read?rel=${encodeURIComponent(rel)}`);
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

  async checkConfig(content: string, expectedWorkDir?: string): Promise<CheckResult> {
    return reqJson<CheckResult>('/api/core/check', post({ content: normalizeUtf8Lf(content), expectedWorkDir }));
  }

  async listBackups(expectedWorkDir?: string): Promise<BackupEntry[]> {
    const data = await scopedGet<{ backups: BackupEntry[] }>('/api/backups', expectedWorkDir);
    return data.backups || [];
  }

  async readBackup(name: string, expectedWorkDir?: string): Promise<string> {
    const data = await scopedGet<{ content: string }>(`/api/backups/read?name=${encodeURIComponent(name)}`, expectedWorkDir);
    return data.content;
  }

  async controlService(action: ServiceAction, configFile?: string, expectedWorkDir?: string): Promise<ServiceResult> {
    return reqJson<ServiceResult>('/api/service', post({ action, configFile, expectedWorkDir }));
  }

  async readLogs(rel?: string, tail = 150): Promise<LogResult> {
    const q = new URLSearchParams({ tail: String(tail) });
    if (rel) q.set('rel', rel);
    return reqJson<LogResult>(`/api/logs?${q.toString()}`);
  }

  async fetchSubscription(opts: SubscriptionOptions): Promise<SubFetchResult> {
    return reqJsonSafe<SubFetchResult>('/api/sub/fetch', post({ ...opts }));
  }

  async listProfiles(expectedWorkDir?: string): Promise<ProfileEntry[]> {
    const data = await scopedGet<{ profiles: ProfileEntry[] }>('/api/profiles', expectedWorkDir);
    return data.profiles || [];
  }

  async saveProfile(name: string, content: string, options?: { createOnly?: boolean }, expectedWorkDir?: string): Promise<{ ok: boolean; name: string }> {
    return reqJson('/api/profiles/save', post({ name, content: normalizeUtf8Lf(content), createOnly: options?.createOnly, expectedWorkDir }));
  }

  async activateProfile(name: string, targetConfig = 'config.json', opts: ActivateOptions = {}): Promise<ActivateResult> {
    const result = await reqJsonSafe<ActivateResult>('/api/profiles/activate', post({ name, targetConfig, ...opts }));
    if (result.skipped === undefined && result.check?.skipped) return { ...result, skipped: true };
    return result;
  }

  async deleteProfile(name: string, expectedWorkDir?: string): Promise<{ ok: boolean }> {
    return reqJson('/api/profiles/delete', post({ name, expectedWorkDir }));
  }

  async renameProfile(from: string, to: string, expectedWorkDir?: string): Promise<{ ok: boolean; name: string }> {
    return reqJson('/api/profiles/rename', post({ from, to, expectedWorkDir }));
  }

  async getBox4Extra(expectedWorkDir?: string): Promise<Box4ExtraInfo> {
    return scopedGet<Box4ExtraInfo>('/api/box4/extra', expectedWorkDir);
  }

  async fixBox4Cgnat(expectedWorkDir?: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    return reqJsonSafe('/api/box4/fix-cgnat', post({ expectedWorkDir }));
  }

  async updateBox4Settings(patch: Record<string, string | number | boolean>, expectedWorkDir?: string): Promise<{ ok: boolean; message?: string; error?: string }> {
    return reqJsonSafe('/api/box4/update', post(expectedWorkDir ? { ...patch, expectedWorkDir } : patch));
  }
}
