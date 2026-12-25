import type { EnvInfo, PlatformBridge } from '../core/types';
import { KsuBridge } from './ksuBridge';
import { HttpBridge } from './httpBridge';
import { OfflineBridge } from './offlineBridge';

export const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')])/;

type EarlyFetch = { env: Promise<EnvInfo | null>; cfg: Promise<any> };

const PROBE_TIMEOUT_MS = 2000;

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

const readJsonOrNull = (url: string, init?: RequestInit) =>
  fetch(url, init).then((r) => (r.ok ? r.json() : null)).catch(() => null);

export async function createPlatformBridge(): Promise<PlatformBridge> {
  if (typeof window !== 'undefined' && typeof window.ksu?.exec === 'function') {
    return new KsuBridge();
  }

  // index.html starts both requests before the bundle loads; fall back to issuing them here (e.g. dev server)
  const early = (typeof window !== 'undefined' ? (window as any).__sbEarly : undefined) as EarlyFetch | undefined;
  const earlyConfig = early?.cfg ?? readJsonOrNull('/api/fs/read?rel=config.json');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const data = await withTimeout(early?.env ?? readJsonOrNull('/api/env', { signal: ctrl.signal }), PROBE_TIMEOUT_MS);
    if (data && data.adapter === 'http') {
      // Hand the probe result and config read over so the first getEnv()/readFile() do not repeat round trips
      return new HttpBridge(data, { rel: 'config.json', pending: earlyConfig });
    }
  } finally {
    clearTimeout(timer);
  }

  return new OfflineBridge();
}
