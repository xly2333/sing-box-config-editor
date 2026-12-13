import type { PlatformBridge } from '../core/types';
import { KsuBridge } from './ksuBridge';
import { HttpBridge } from './httpBridge';
import { OfflineBridge } from './offlineBridge';

export async function createPlatformBridge(): Promise<PlatformBridge> {
  if (typeof window !== 'undefined' && typeof window.ksu?.exec === 'function') {
    return new KsuBridge();
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch('/api/env', { signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data && data.adapter === 'http') { return new HttpBridge(); } }
  } catch {
    // fallback to offline
  }

  return new OfflineBridge();
}
