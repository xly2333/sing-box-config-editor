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

// Older servers, offline and KSU may omit workDir. A supplied origin, even
// on a 404 that would permit creating a companion, must match the snapshot.
export async function checkedRead(pending: Promise<FileReadResult>, expected: string, retry = false) {
  const check = (dir: unknown) => {
    // Once a server supplied a conflicting origin, omission cannot clear the conflict.
    if ((retry || dir !== undefined) && !sameDirectory(dir, expected)) throw new WorkspaceMismatch();
  };
  const result = await pending.catch(error => {
    check(error?.workDir);
    throw error;
  });
  check(result.workDir);
  return result;
}
