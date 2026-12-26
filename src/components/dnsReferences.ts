import { isRecord, isUnconditionalRule } from '../core/analyzerHelpers';
import { patchJsonc } from '../core/jsonc';

export function dnsInsertIndex(rules: any[], mode: 'before-final' | 'before-cn' | 'top') {
  const terminal = rules.findIndex(r => isUnconditionalRule(r) &&
    (['reject', 'predefined', 'route'].includes(r.action) || (!r.action && typeof r.server === 'string')));
  const end = terminal < 0 ? rules.length : terminal;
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
  let next = patchJsonc(raw, ['dns', 'servers', index, 'tag'], tag);
  if (!old) return next;
  type Path = Array<string | number>;
  const update = (path: Path, value: unknown) => {
    if (value === old) next = patchJsonc(next, path, tag);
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
  return next;
}
