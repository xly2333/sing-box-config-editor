import type { EnvInfo, PlatformBridge } from '../core/types';
import { HttpBridge, primedOrNull } from './httpBridge';
import { OfflineBridge } from './offlineBridge';

export { CGNAT8_RE } from './ksuShell';

type EarlyFetch = { env: Promise<EnvInfo | null>; cfg: Promise<any> };

const readJsonOrNull = (url: string, init?: RequestInit) =>
  fetch(url, init).then((r) => (r.ok ? r.json() : null)).catch(() => null);

export async function createPlatformBridge(): Promise<PlatformBridge> {
  if (typeof window !== 'undefined' && typeof window.ksu?.exec === 'function') {
    const { KsuBridge } = await import('./ksuBridge');
    return new KsuBridge();
  }

  // index.html starts both requests before the bundle loads; fall back to issuing them here (e.g. dev server)
  const early = (typeof window !== 'undefined' ? (window as any).__sbEarly : undefined) as EarlyFetch | undefined;
  const earlyConfig = early?.cfg ?? readJsonOrNull('/api/fs/read?rel=config.json');
  const ctrl = new AbortController();
  void earlyConfig.catch(() => null);
  try {
    // Keep index.html's 8 s warmup budget. Windows process discovery can exceed 2 s.
    const primed = early && await primedOrNull(early.env);
    const data = primed?.adapter === 'http' ? primed
      : await primedOrNull(readJsonOrNull('/api/env', { signal: ctrl.signal }));
    if (data && data.adapter === 'http') {
      // Hand the probe result and config read over so the first getEnv()/readFile() do not repeat round trips
      return new HttpBridge(data, { rel: 'config.json', pending: earlyConfig });
    }
  } finally {
    ctrl.abort();
  }

  return new OfflineBridge();
}
