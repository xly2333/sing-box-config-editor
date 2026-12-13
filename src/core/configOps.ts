import { parseJsonc, patchJsonc } from './jsonc';

export function addProviderToConfig(raw: string, prov: Record<string, any>, attachGroups: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const provs: any[] = Array.isArray(cfg.providers) ? cfg.providers : [];
  let next = Array.isArray(cfg.providers)
    ? patchJsonc(raw, ['providers', provs.length], prov)
    : patchJsonc(raw, ['providers'], [prov]);
  if (attachGroups.length > 0) {
    const { data: c2 } = parseJsonc<any>(next);
    (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, idx: number) => {
      if (!ob?.tag || !attachGroups.includes(ob.tag) || ob.use_all_providers) return;
      const list: string[] = Array.isArray(ob.providers) ? [...ob.providers] : [];
      if (!list.includes(prov.tag)) {
        list.push(prov.tag);
        next = patchJsonc(next, ['outbounds', idx, 'providers'], list);
      }
    });
  }
  return next;
}

export function removeProviderFromConfig(raw: string, idx: number, tag: string): string {
  let next = patchJsonc(raw, ['providers', idx], undefined);
  const { data: cfg } = parseJsonc<any>(next);
  if (Array.isArray(cfg?.outbounds)) {
    cfg.outbounds.forEach((ob: any, i: number) => {
      if (Array.isArray(ob?.providers) && ob.providers.includes(tag)) {
        const f = ob.providers.filter((p: string) => p !== tag);
        next = patchJsonc(next, ['outbounds', i, 'providers'], f.length ? f : undefined);
      }
    });
  }
  return next;
}

export function addOutboundGroupToConfig(raw: string, group: Record<string, any>): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  return patchJsonc(raw, ['outbounds', obs.length], group);
}

export function removeOutboundGroupFromConfig(raw: string, idx: number): string {
  return patchJsonc(raw, ['outbounds', idx], undefined);
}

export function addRouteRuleToConfig(raw: string, rule: Record<string, any>, insertIdx?: number): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const rules: any[] = Array.isArray(cfg.route?.rules) ? [...cfg.route.rules] : [];
  const pos = insertIdx !== undefined && insertIdx >= 0 && insertIdx <= rules.length ? insertIdx : rules.length;
  rules.splice(pos, 0, rule);
  return patchJsonc(raw, ['route', 'rules'], rules);
}

export function moveRouteRuleInConfig(raw: string, fromIdx: number, toIdx: number): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const rules: any[] = Array.isArray(cfg?.route?.rules) ? [...cfg.route.rules] : [];
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= rules.length || toIdx >= rules.length) return raw;
  const [it] = rules.splice(fromIdx, 1);
  rules.splice(toIdx, 0, it);
  return patchJsonc(raw, ['route', 'rules'], rules);
}

export function removeRouteRuleFromConfig(raw: string, idx: number): string {
  return patchJsonc(raw, ['route', 'rules', idx], undefined);
}
