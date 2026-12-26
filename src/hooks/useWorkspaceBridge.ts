import { HttpBridge, isWorkspaceConflict } from '../adapters/httpBridge';
import { configPaths } from '../adapters/workspaceConfig';
import { checkedRead, WorkspaceMismatch } from '../core/workspaceRead';
import type { FileReadResult, PlatformBridge } from '../core/types';

export function changeDirectory(b: PlatformBridge, workDir: string, expected: string) {
  return b instanceof HttpBridge ? b.setWorkDir(workDir, expected) : b.setWorkDir(workDir);
}

export async function discover(b: PlatformBridge) {
  const env = await b.getEnv();
  if (typeof env.workDir !== 'string' || !env.workDir.trim()) throw new Error('未识别工作目录');
  const names = (list: unknown) => configPaths(new Set(Array.isArray(list)
    ? list.filter((s): s is string => typeof s === 'string' && !!s.trim()) : []));
  const files = names(env.configFiles);
  if (!files.length) files.push(...names(await b.listConfigFiles?.()));
  if (!files.length) files.push('config.json');
  return { info: { ...env, configFiles: files }, files };
}

// For HTTP even a missing file can authorize a later create. Verify its origin.
// Keep ordinary I/O errors distinct from missing files and directory conflicts.
export async function readSnapshot(b: PlatformBridge, pending: Promise<FileReadResult>, dir: string, retry: boolean) {
  const read = await checkedRead(pending, dir, retry).catch(error => {
    if (b.kind === 'http' && error?.status === 404 && error.workDir === undefined) throw new WorkspaceMismatch();
    throw error;
  });
  if (b.kind === 'http' && read.workDir === undefined) throw new WorkspaceMismatch();
  return read;
}

export function workspaceBridge(
  b: PlatformBridge, dir: string, configFile: string, canWrite: () => boolean,
  beginReadRetry?: () => () => void,
  onMismatch?: (message: string) => void
): PlatformBridge {
  const http = b instanceof HttpBridge ? b : null;
  function guard() {
    if (!dir || !canWrite()) throw new Error('工作区已变更或正在写入，请重试');
  }
  // Some adapters resolve errors as results, others throw. A name collision
  // or a skipped pre-check may also use HTTP 409 and must not lock the editor.
  async function perform<T>(operation: () => Promise<T>): Promise<T> {
    guard();
    const report = (value: unknown) => {
      if (isWorkspaceConflict(value)) onMismatch?.('后端工作目录已改变，已保留草稿并暂停写入，请重新加载工作区。');
    };
    try {
      const result = await operation();
      report(result);
      return result;
    } catch (error) {
      report(error);
      throw error;
    }
  }
  async function read(rel: string) {
    try {
      return await readSnapshot(b, b.readFile(rel), dir, false);
    } catch (error) {
      if (!(error instanceof WorkspaceMismatch)) throw error;
      const finish = beginReadRetry?.();
      try { return await readSnapshot(b, b.readFile(rel), dir, true); }
      finally { finish?.(); }
    }
  }
  // Invoke methods on the original instance. KSU keeps mutable state.
  return {
    kind: b.kind,
    getEnv: () => b.getEnv(),
    setWorkDir: async () => { throw new Error('请通过工作区切换目录'); },
    listConfigFiles: b.listConfigFiles?.bind(b),
    listDir: b.listDir.bind(b),
    readFile: read,
    listBackups: () => http ? http.listBackups(dir) : b.listBackups(),
    readBackup: name => http ? http.readBackup(name, dir) : b.readBackup(name),
    readLogs: b.readLogs.bind(b),
    getBox4Extra: b.getBox4Extra && (() => http ? http.getBox4Extra(dir) : b.getBox4Extra!()),
    listProfiles: b.listProfiles && (() => http ? http.listProfiles(dir) : b.listProfiles!()),
    toast: b.toast?.bind(b),
    checkConfig: content => perform(() => http ? http.checkConfig(content, dir) : b.checkConfig(content)),
    writeFile: (rel, content, opts) => perform(() => b.writeFile(rel, content, { ...opts, expectedWorkDir: dir })),
    activateProfile: b.activateProfile && ((name, target, opts) =>
      perform(() => b.activateProfile!(name, target, { ...opts, expectedWorkDir: dir }))),
    fetchSubscription: b.fetchSubscription && (async opts => {
      const request = { ...opts, expectedWorkDir: dir, configFile };
      const result = await perform(() => b.fetchSubscription!(request));
      guard();
      return result;
    }),
    saveProfile: b.saveProfile && ((name, content) => perform(() =>
      http ? http.saveProfile(name, content, dir) : b.saveProfile!(name, content))),
    deleteProfile: b.deleteProfile && (name => perform(() =>
      http ? http.deleteProfile(name, dir) : b.deleteProfile!(name))),
    renameProfile: b.renameProfile && ((from, to) => perform(() =>
      http ? http.renameProfile(from, to, dir) : b.renameProfile!(from, to))),
    controlService: (action, file) => perform(() =>
      http ? http.controlService(action, file, dir) : b.controlService(action, file)),
    updateBox4Settings: b.updateBox4Settings && (patch => perform(() =>
      http ? http.updateBox4Settings(patch, dir) : b.updateBox4Settings!(patch))),
    fixBox4Cgnat: b.fixBox4Cgnat && (() => perform(() =>
      http ? http.fixBox4Cgnat(dir) : b.fixBox4Cgnat!()))
  };
}
