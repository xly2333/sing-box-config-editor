import type { ConfigAnalysis } from '../core/types';
import { isConfigPath } from '../adapters/workspaceConfig';
import { fileKey, providerKeys, providerList, sameFile } from '../core/providerPaths';
import { removeProviderFromConfig, setGroupUseAllProviders } from '../core/configOps';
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
  return setGroupUseAllProviders(raw, group.tag, all, true);
}

export function removeProviderEntry(raw: string, { key, index, provider }: ReturnType<typeof providerEntries>[number]) {
  if (!isTag(provider?.tag)) return raw;
  return removeProviderFromConfig(raw, { key, index, tag: provider.tag });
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
