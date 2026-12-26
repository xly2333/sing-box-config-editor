import { isRecord, dnsRuleInsertIndex } from '../core/analyzerHelpers';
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
  type Path = Array<string | number>;
  const patches: Array<{ path: Path; value: string }> = [{ path: ['dns', 'servers', index, 'tag'], value: tag }];
  if (!old) return patchJsoncMany(raw, patches);
  const update = (path: Path, value: unknown) => {
    if (value === old) patches.push({ path, value: tag });
  };
  update(['dns', 'final'], cfg.dns?.final);
  const visit = (obj: unknown, path: Path) => {
    if (Array.isArray(obj)) {
      obj.forEach((child, idx) => visit(child, [...path, idx]));
      return;
    }
    if (!isRecord(obj)) return;
    if (path[1] === 'rules' && (path[0] === 'dns' || (path[0] === 'route' && obj.action === 'resolve'))) {
      update([...path, 'server'], obj.server);
    }
    for (const [key, value] of Object.entries(obj)) {
      const field = [...path, key];
      if (['domain_resolver', 'address_resolver', 'default_domain_resolver'].includes(key)) {
        if (isRecord(value)) update([...field, 'server'], value.server);
        else update(field, value);
      } else if (value && typeof value === 'object') visit(value, field);
    }
  };
  visit(cfg, []);
  return patchJsoncMany(raw, patches);
}
