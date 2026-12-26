export const providerKeys = ['providers', 'outbound_providers'] as const;

// Read both spellings, but keep array indices anchored to one original JSONC field for edits.
export function providerList(cfg: any): any[] {
  return providerKeys.flatMap(key => Array.isArray(cfg?.[key]) ? cfg[key] : []);
}

export function getProviderKey(cfg: any) {
  return providerKeys.find(key => Array.isArray(cfg?.[key]) && cfg[key].length > 0)
    ?? providerKeys.find(key => Array.isArray(cfg?.[key])) ?? 'providers';
}

// Keep the original path for I/O. Fold aliases only for collision checks.
export function relativeFile(path: unknown): string {
  if (typeof path !== 'string' || path !== path.trim() || /^[\\/]|[<>:"|?*\x00-\x1f]|[\\/]$/.test(path)) return '';
  const parts = path.split(/[\\/]+/).filter(p => p && p !== '.');
  if (parts.some(p => /[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) return '';
  return parts.join('/');
}

export const fileKey = (path: unknown) => relativeFile(path).toLowerCase();

export function sameFile(path: unknown, key: string) {
  if (!key || typeof path !== 'string') return false;
  const normalized = path.trim().toLowerCase().replace(/\\/g, '/').replace(/\/+/g, '/');
  const stack: string[] = [];
  for (const part of normalized.split('/')) {
    if (part === '..') stack.pop();
    else if (part && part !== '.') stack.push(part.replace(/[. ]+$/, ''));
  }
  const canonical = stack.join('/');
  return canonical === key || (/^(?:\/|[a-z]:\/)/.test(normalized) && canonical.endsWith('/' + key));
}
