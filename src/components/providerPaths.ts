import type { ConfigAnalysis } from '../core/types';
import { isConfigPath } from '../adapters/workspaceConfig';

export const isTag = (tag: unknown): tag is string => typeof tag === 'string' && !!tag.trim();
export const isGroup = (o: any) => isTag(o?.tag) && (o.type === 'urltest' || o.type === 'selector');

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

export function allProviders(analysis: ConfigAnalysis): any[] {
  return ['providers', 'outbound_providers'].flatMap(k => {
    const list = analysis.parsed?.[k];
    return Array.isArray(list) ? list : [];
  });
}

export function providerConflict(analysis: ConfigAnalysis, files: string[], tag: unknown, path: unknown, self?: any) {
  if (!isTag(tag)) return '请先指定有效的 Provider 标识';
  const others = allProviders(analysis).filter(p => p && p !== self);
  if (others.some(p => p.tag === tag)) return 'Provider 标识重复，请更换 tag';
  const key = fileKey(path);
  if (!key || /\.srs$/.test(key)) return '请先在源码中为 Provider 指定合法的相对缓存路径';
  if (analysis.expandedRuleSets.some(rs => sameFile(rs.path, key))) return '缓存路径与规则集冲突';
  if (others.some(p => sameFile(p.path, key))) return '缓存路径与其他 Provider 冲突';
  if (files.some(f => sameFile(f, key)) || /(^|\/)(config|sing-box|singbox)\.jsonc?$/.test(key)
    || (self?.type !== 'local' && isConfigPath(key))) return '缓存路径与主配置冲突';
  return '';
}
