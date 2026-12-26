import { HttpBridge } from '../adapters/httpBridge';
import { normalizeUtf8Lf } from '../core/jsonc';
import { checkedRead, WorkspaceMismatch } from '../core/workspaceRead';
import type { PlatformBridge, SubFetchResult, ActivateResult, WriteResult } from '../core/types';

// Some W1 HTTP methods have no options argument. Supply the same directory
// in the JSON body. Both backends compare header strings without URL decoding.
async function post<T>(path: string, expectedWorkDir: string, body: object): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch('/api/' + path, {
      method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, expectedWorkDir })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = data?.error || 'HTTP ' + response.status;
      const validation = response.status === 422 && ['profiles/activate', 'fs/write', 'sub/fetch'].includes(path);
      const consent = response.status === 409 && path === 'profiles/activate' &&
        (data?.needsConfirm === true || data?.skipped === true || data?.check?.skipped === true);
      if (validation || consent) return { ...data, ok: false, error };
      throw Object.assign(new Error(error), { status: response.status });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('工作区响应无效');
    return data;
  } finally { clearTimeout(timer); }
}

// Match HttpBridge's resolved error results for profile activation,
// subscription fetching and Box4 writes. Other HTTP errors carry .status.
async function safePost<T extends { ok: boolean; error?: string }>(path: string, dir: string, body: object): Promise<T> {
  try { return await post<T>(path, dir, body); }
  catch (e: any) { return { ok: false, error: e?.message || String(e) } as T; }
}

export function changeDirectory(b: PlatformBridge, workDir: string, expected: string) {
  return b instanceof HttpBridge && expected
    ? post<{ ok: boolean; workDir: string }>('env/workdir', expected, { workDir })
    : b.setWorkDir(workDir);
}

export function workspaceBridge(
  b: PlatformBridge, dir: string, configFile: string, canWrite: () => boolean,
  beginReadRetry?: () => () => void
): PlatformBridge {
  const http = b instanceof HttpBridge;
  const bodyOnly = http && /[^\x20-\x7e]/.test(dir);
  function guard() {
    if (!dir || !canWrite()) throw new Error('工作区已变更或正在写入，请重试');
  }
  // Always invoke adapter methods on the original instance (KSU keeps mutable state).
  return {
    kind: b.kind,
    getEnv: () => b.getEnv(),
    setWorkDir: async () => { throw new Error('请通过工作区切换目录'); },
    listConfigFiles: b.listConfigFiles?.bind(b),
    listDir: b.listDir.bind(b),
    readFile: async rel => {
      try { return await checkedRead(b.readFile(rel), dir); }
      catch (error) {
        if (!(error instanceof WorkspaceMismatch)) throw error;
        const finish = beginReadRetry?.();
        try { return await checkedRead(b.readFile(rel), dir, true); }
        finally { finish?.(); }
      }
    },
    listBackups: b.listBackups.bind(b),
    readBackup: b.readBackup.bind(b),
    readLogs: b.readLogs.bind(b),
    getBox4Extra: b.getBox4Extra?.bind(b),
    listProfiles: b.listProfiles?.bind(b),
    toast: b.toast?.bind(b),
    checkConfig: content => http
      ? post('core/check', dir, { content: normalizeUtf8Lf(content) }) : b.checkConfig(content),
    writeFile: async (rel, content, opts) => {
      guard();
      if (!bodyOnly) return b.writeFile(rel, content, { ...opts, expectedWorkDir: dir });
      const result = await post<WriteResult>('fs/write', dir,
        { rel, content: normalizeUtf8Lf(content), ...opts });
      return { ...result, rel: result.rel ?? rel };
    },
    activateProfile: b.activateProfile && (async (name, targetConfig, opts) => {
      guard();
      if (!http) return b.activateProfile!(name, targetConfig, { ...opts, expectedWorkDir: dir });
      const result = await safePost<ActivateResult>('profiles/activate', dir,
        { name, targetConfig: targetConfig ?? 'config.json', ...opts });
      return result.skipped === undefined && result.check?.skipped ? { ...result, skipped: true } : result;
    }),
    fetchSubscription: b.fetchSubscription && (async opts => {
      guard();
      const request = { ...opts, expectedWorkDir: dir, configFile };
      const result = bodyOnly ? await safePost<SubFetchResult>('sub/fetch', dir, request)
        : await b.fetchSubscription!(request);
      guard();
      return result;
    }),
    saveProfile: b.saveProfile && (async (name, content) => {
      guard();
      return http ? post('profiles/save', dir, { name, content: normalizeUtf8Lf(content) }) : b.saveProfile!(name, content);
    }),
    deleteProfile: b.deleteProfile && (async name => {
      guard();
      return http ? post('profiles/delete', dir, { name }) : b.deleteProfile!(name);
    }),
    renameProfile: b.renameProfile && (async (from, to) => {
      guard();
      return http ? post('profiles/rename', dir, { from, to }) : b.renameProfile!(from, to);
    }),
    controlService: async (action, configFile) => {
      guard();
      return http ? post('service', dir, { action, configFile }) : b.controlService(action, configFile);
    },
    updateBox4Settings: b.updateBox4Settings && (async patch => {
      guard();
      return http ? safePost('box4/update', dir, patch) : b.updateBox4Settings!(patch);
    }),
    fixBox4Cgnat: b.fixBox4Cgnat && (async () => {
      guard();
      return http ? safePost('box4/fix-cgnat', dir, {}) : b.fixBox4Cgnat!();
    })
  };
}
