import type { PlatformBridge } from '../core/types';
import { KsuBridge } from './ksuBridge';
import { HttpBridge } from './httpBridge';
import { OfflineBridge } from './offlineBridge';

export const CGNAT8_RE = /(^|[\s"'=(])100\.0\.0\.0\/8($|[\s"')])/;

export async function createPlatformBridge(): Promise<PlatformBridge> {
  if (typeof window !== 'undefined' && typeof window.ksu?.exec === 'function') {
    return new KsuBridge();
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetch('/api/env', { signal: ctrl.signal });
    if (res.ok) {
      const data = await res.json();
      if (data && data.adapter === 'http') {
        return new HttpBridge();
      }
    }
  } catch {
    // fallback to offline
  } finally {
    clearTimeout(timer);
  }

  return new OfflineBridge();
}
