import { httpError, pathKey } from './fs-utils.mjs';

// Subscription fetches are serialized per path. Track other writers even while
// a fetch is queued, so a manual save takes precedence over all earlier pulls.
export let workDirEpoch = 0;
const versions = new Map();

export function workspaceSwitched() {
  workDirEpoch++;
  versions.clear();
}

export function markWritten(file) {
  const key = pathKey(file);
  versions.set(key, (versions.get(key) ?? 0) + 1);
}

export function captureWriteGuard(target, epoch) {
  const key = pathKey(target);
  const version = versions.get(key);
  return () => {
    if (epoch !== workDirEpoch || versions.get(key) !== version) {
      throw httpError(409, '工作目录或订阅文件已更新，已保留现有文件', 'STALE_WRITE');
    }
  };
}
