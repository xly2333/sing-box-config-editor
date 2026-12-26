import { parseProviderFile } from './analyzerHelpers';
import { PROXY_OUTBOUND_TYPES } from './outboundTypes';
import { fileKey, relativeFile, sameFile } from './providerPaths';
import type { AnalyzeOptions, ExpandedRuleSet, LintIssue, ParsedProviderFile, ProviderFileMeta } from './types';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';

function sourcePath(value: unknown) {
  const path = relativeFile(value);
  return /^source\/[^/]+\.json$/i.test(path) && path.toLowerCase() !== 'source/direct.json' ? path : '';
}

function hasNodes(file: ParsedProviderFile | ProviderFileMeta) {
  if ('hasProxyNodes' in file) return file.hasProxyNodes;
  return !file.loadError && !file.notFound && !file.parseError &&
    file.nodes.some(node => PROXY_OUTBOUND_TYPES.has(node.type.toLowerCase()));
}

// Keep only path and classification when a draft drops its last reference.
// Never retain the raw subscription or copy node credentials into diagnostics.
export function updateProviderMeta(previous: ProviderFileMeta[], files: ParsedProviderFile[]) {
  const known = new Map(previous.map(f => [fileKey(f.relPath), f]));
  let changed = false;
  for (const file of files) {
    const relPath = sourcePath(file.relPath);
    if (!relPath) continue;
    const key = fileKey(relPath);
    if (!hasNodes(file)) changed = known.delete(key) || changed;
    else if (!known.has(key)) {
      known.set(key, { relPath, hasProxyNodes: true });
      changed = true;
    }
  }
  return changed ? [...known.values()] : previous;
}

export function bundleProviderMeta(files?: Record<string, string>) {
  const result: ProviderFileMeta[] = [];
  for (const [path, raw] of Object.entries(files ?? {})) {
    const relPath = sourcePath(path);
    if (relPath && hasNodes(parseProviderFile(raw))) result.push({ relPath, hasProxyNodes: true });
  }
  return result;
}

export function checkLocalProviders(cfg: Record<string, any>, ruleSets: ExpandedRuleSet[],
  options: AnalyzeOptions, issues: LintIssue[]) {
  const text = options.lang === 'en' ? en : zh;
  const paths = new Set<string>(), urls = new Set<string>();
  const otherPaths: string[] = [];
  let duplicatePath = false, duplicateUrl = false;
  // Both extension spellings can coexist. A reference in either owns its file.
  for (const list of [cfg.outbound_providers, cfg.providers]) {
    if (!Array.isArray(list)) continue;
    for (const provider of list) {
      const path = typeof provider?.path === 'string' ? provider.path.trim() : '';
      const url = typeof provider?.download_url === 'string' ? provider.download_url.trim() : '';
      if (path) {
        const key = fileKey(path);
        if (!key) otherPaths.push(path);
        if (paths.has(key || path)) duplicatePath = true;
        paths.add(key || path);
      }
      if (url && urls.has(url)) duplicateUrl = true;
      if (url) urls.add(url);
    }
  }
  const unused = new Map<string, string>();
  for (const file of options.companionFiles ?? []) {
    const path = sourcePath(file.relPath), key = fileKey(path);
    if (!key || !hasNodes(file) || paths.has(key) || otherPaths.some(p => sameFile(p, key)) ||
      ruleSets.some(r => sameFile(r.path, key))) continue;
    unused.set(key, path);
  }
  const detail = [];
  if (duplicatePath) detail.push(text.repeatedPath);
  if (duplicateUrl) detail.push(text.repeatedUrl);
  if (unused.size) detail.push(text.unused([...unused.values()].join(', ')));
  if (detail.length) issues.push({
    id: 'unused-local-provider', severity: 'info', category: 'reference',
    title: text.providerTitle, detail: detail.join(' ')
  });
}
