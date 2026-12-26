import type { ConfigAnalysis } from '../core/types';
import { isConfigPath } from '../adapters/workspaceConfig';
import { getProviderKey, fileKey, providerKeys, providerList, sameFile } from '../core/providerPaths';
import { isGroupUsingProvider, removeProviderFromConfig, setProviderGroupBinding } from '../core/configOps';
import { toStringArray } from '../core/analyzerHelpers';
import { parseJsonc, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
export { relativeFile, fileKey, sameFile } from '../core/providerPaths';

export const isTag = (tag: unknown): tag is string => typeof tag === 'string' && !!tag.trim();
export const isGroup = (o: any) => isTag(o?.tag) && (o.type === 'urltest' || o.type === 'selector');

export function providerEntries(analysis: ConfigAnalysis): Array<{ key: 'providers' | 'outbound_providers'; index: number; provider: any }> {
  const cfg = analysis.parsed;
  return providerKeys.flatMap(key => Array.isArray(cfg?.[key])
    ? cfg[key].map((provider: any, index: number) => ({ key, index, provider }))
    : []);
}

export function allProviders(analysis: ConfigAnalysis): any[] {
  return providerList(analysis.parsed);
}

export function uniqueTag(items: any[], tag: string) {
  return isTag(tag) && items.filter(item => item?.tag === tag).length === 1;
}

export function setAllProviders(raw: string, analysis: ConfigAnalysis, index: number, all: boolean) {
  const group = analysis.parsed?.outbounds?.[index];
  const entries = providerEntries(analysis);
  const tags = entries.map(e => e.provider?.tag).filter(isTag);
  if (!isGroup(group) || !tags.length || new Set(tags).size !== entries.length) return raw;
  const path = ['outbounds', index];
  let next = patchJsonc(raw, [...path, 'use_all_providers'], all || undefined);
  for (const key of providerKeys) {
    const list = entries.filter(e => e.key === key).map(e => e.provider.tag);
    if (!all && list.length) next = patchJsonc(next, [...path, key], list);
    else if (group[key] !== undefined) next = patchJsonc(next, [...path, key], undefined);
  }
  return next;
}

export function removeProviderEntry(raw: string, { key, index, provider }: ReturnType<typeof providerEntries>[number]) {
  const { data: cfg } = parseJsonc(raw);
  const tag = provider.tag;
  if (cfg?.[key]?.[index]?.tag !== tag || !uniqueTag(providerList(cfg), tag)) return raw;
  if (getProviderKey(cfg) === key) return removeProviderFromConfig(raw, index, tag);

  // Removing from the secondary field leaves the primary field in place.
  // Reuse the core's last-member and direct fallback checks for explicit bindings.
  const groups = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  let next = raw;
  for (const [i, group] of groups.entries()) {
    if (!isGroupUsingProvider(group, tag)) continue;
    if (group.use_all_providers) {
      for (const field of providerKeys) {
        const list = toStringArray(group[field]);
        if (!list.includes(tag)) continue;
        const keep = list.filter(t => t !== tag);
        next = patchJsonc(next, ['outbounds', i, field], keep.length ? keep : undefined);
      }
    } else {
      if (!uniqueTag(groups, group.tag)) return raw;
      const updated = setProviderGroupBinding(next, tag, group.tag, false);
      if (updated === next) return raw;
      next = updated;
    }
  }
  return removeJsoncArrayItem(next, [key], index);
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
