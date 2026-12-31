import { dnsRuleInsertIndex } from '../core/analyzerHelpers';
import { collectDnsReferences } from '../core/dnsReferences';
import { hasDuplicateInSections, patchJsoncMany } from '../core/jsonc';

export function dnsInsertIndex(rules: any[], mode: 'before-final' | 'before-cn' | 'top') {
  const end = dnsRuleInsertIndex(rules);
  if (mode === 'top') {
    let pos = 0;
    while (pos < Math.min(4, end) && ['reject', 'predefined'].includes(rules[pos]?.action)) pos++;
    return pos;
  }
  if (mode === 'before-cn') {
    const cn = rules.findIndex(r => /"[.]?cn"/.test(JSON.stringify(r)));
    if (cn >= 0) return Math.min(cn, end);
  }
  return end;
}

// Patch only DNS references. A proxy's server address may be identical to a DNS tag.
export function renameDns(raw: string, cfg: Record<string, any>, index: number, old: string, tag: string) {
  // A later duplicate may hide the old tag from the parsed object entirely.
  if (hasDuplicateInSections(raw, ['dns', 'route', 'inbounds', 'outbounds', 'endpoints', 'services', 'providers', 'outbound_providers'])) return raw;
  const patches: Array<{ path: Array<string | number>; value: string }> = [{ path: ['dns', 'servers', index, 'tag'], value: tag }];
  if (!old) return patchJsoncMany(raw, patches);
  for (const ref of collectDnsReferences(cfg)) {
    if (ref.tag === old) patches.push({ path: ref.path, value: tag });
  }
  return patchJsoncMany(raw, patches);
}
