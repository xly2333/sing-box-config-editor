import type { FileReadResult } from './types';

export class WorkspaceMismatch extends Error {
  constructor() { super('读取来源与工作目录不一致，已暂停写入，请重新加载工作区'); }
}

function directoryKey(dir: string) {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(dir);
  const path = windows ? dir.replace(/\\/g, '/').toLowerCase() : dir;
  // Preserve roots and POSIX case. The servers already resolve absolute paths.
  const clean = path.replace(/(?:\/\.)+(?=\/|$)/g, '').replace(/\/+$/, '');
  return windows && /^[a-z]:$/.test(clean) ? clean + '/' : clean || '/';
}

export function sameDirectory(actual: unknown, expected: string) {
  return typeof actual === 'string' && !!actual && !!expected && directoryKey(actual) === directoryKey(expected);
}

export interface ReadOriginOptions {
  retry?: boolean;
  requireOrigin?: boolean;
}

// Offline and KSU have no origin on success. Both HTTP backends return rel.
// Pass requireOrigin for HTTP wrappers which project away the wire fields.
export async function checkedRead(pending: Promise<FileReadResult>, expected: string,
  retry: boolean | ReadOriginOptions = false, requireOrigin = false) {
  const strict = requireOrigin || (typeof retry === 'boolean' ? retry : retry.retry || retry.requireOrigin);
  const check = (dir: unknown, http = false) => {
    if ((strict || http || dir !== undefined) && !sameDirectory(dir, expected)) throw new WorkspaceMismatch();
  };
  const result = await pending.catch(error => {
    check(error?.workDir, Number(error?.status) === 404);
    throw error;
  });
  if (!result || typeof result !== 'object') throw new WorkspaceMismatch();
  check(result.workDir, Object.hasOwn(result, 'rel') || Object.hasOwn(result, 'workDir'));
  return result;
}
