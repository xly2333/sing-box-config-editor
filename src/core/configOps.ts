import { insertJsoncArrayItem, moveJsoncArrayItem, parseJsonc, patchJsonc } from './jsonc';

export function addProviderToConfig(raw: string, prov: Record<string, any>, attachGroups: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const provs: any[] = Array.isArray(cfg.providers) ? cfg.providers : [];
  let next = Array.isArray(cfg.providers)
    ? insertJsoncArrayItem(raw, ['providers'], provs.length, prov)
    : patchJsonc(raw, ['providers'], [prov]);
  if (attachGroups.length > 0) {
    const { data: c2 } = parseJsonc<any>(next);
    (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, idx: number) => {
      if (!ob?.tag || !attachGroups.includes(ob.tag) || ob.use_all_providers) return;
      const list: string[] = Array.isArray(ob.providers) ? [...ob.providers] : [];
      if (!list.includes(prov.tag)) {
        next = Array.isArray(ob.providers)
          ? insertJsoncArrayItem(next, ['outbounds', idx, 'providers'], list.length, prov.tag)
          : patchJsonc(next, ['outbounds', idx, 'providers'], [prov.tag]);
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
  return insertJsoncArrayItem(raw, ['outbounds'], obs.length, group);
}

export function removeOutboundGroupFromConfig(raw: string, idx: number): string {
  return patchJsonc(raw, ['outbounds', idx], undefined);
}

export function addRouteRuleToConfig(raw: string, rule: Record<string, any>, insertIdx?: number): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const rules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const pos = insertIdx !== undefined && insertIdx >= 0 && insertIdx <= rules.length ? insertIdx : rules.length;
  return insertJsoncArrayItem(raw, ['route', 'rules'], pos, rule);
}

export function moveRouteRuleInConfig(raw: string, fromIdx: number, toIdx: number): string {
  return moveJsoncArrayItem(raw, ['route', 'rules'], fromIdx, toIdx);
}

export function removeRouteRuleFromConfig(raw: string, idx: number): string {
  return patchJsonc(raw, ['route', 'rules', idx], undefined);
}
