import { insertJsoncArrayItem, moveJsoncArrayItem, parseJsonc, patchJsonc } from './jsonc';
import { dedupOutbounds } from './subConvert';

function getProviderKey(cfg: any): 'providers' | 'outbound_providers' {
  return !Array.isArray(cfg?.providers) && Array.isArray(cfg?.outbound_providers) ? 'outbound_providers' : 'providers';
}

export function addProviderToConfig(raw: string, prov: Record<string, any>, attachGroups: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const pKey = getProviderKey(cfg);
  const provs: any[] = Array.isArray(cfg[pKey]) ? cfg[pKey] : [];
  const existsIdx = provs.findIndex((p) => p?.tag === prov.tag);
  let next = existsIdx !== -1
    ? patchJsonc(raw, [pKey, existsIdx], { ...provs[existsIdx], ...prov })
    : Array.isArray(cfg[pKey])
      ? insertJsoncArrayItem(raw, [pKey], provs.length, prov)
      : patchJsonc(raw, [pKey], [prov]);

  if (attachGroups.length > 0) {
    const { data: c2 } = parseJsonc<any>(next);
    (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, idx: number) => {
      if (!ob?.tag || !attachGroups.includes(ob.tag) || ob.use_all_providers) return;
      const gKey = Array.isArray(ob.outbound_providers) && !Array.isArray(ob.providers) ? 'outbound_providers' : 'providers';
      const list: string[] = Array.isArray(ob[gKey]) ? [...ob[gKey]] : [];
      if (!list.includes(prov.tag)) {
        next = Array.isArray(ob[gKey])
          ? insertJsoncArrayItem(next, ['outbounds', idx, gKey], list.length, prov.tag)
          : patchJsonc(next, ['outbounds', idx, gKey], [prov.tag]);
      }
    });
  }
  return next;
}

export function removeProviderFromConfig(raw: string, idx: number, tag: string): string {
  const { data: c0 } = parseJsonc<any>(raw);
  const pKey = getProviderKey(c0);
  let next = patchJsonc(raw, [pKey, idx], undefined);
  const { data: cfg } = parseJsonc<any>(next);
  if (Array.isArray(cfg?.outbounds)) {
    cfg.outbounds.forEach((ob: any, i: number) => {
      for (const gKey of ['providers', 'outbound_providers'] as const) {
        if (Array.isArray(ob?.[gKey]) && ob[gKey].includes(tag)) {
          const f = ob[gKey].filter((p: string) => p !== tag);
          next = patchJsonc(next, ['outbounds', i, gKey], f.length ? f : undefined);
        }
      }
    });
  }
  return next;
}

export function addInlineNodesToConfig(raw: string, nodes: Record<string, any>[], attachGroups: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg || !nodes.length) return raw;
  const existingObs: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const existingTags = new Set(existingObs.map((o) => String(o?.tag || '')));
  const prepared = dedupOutbounds(nodes).map((n) => {
    let t = String(n.tag || 'node');
    let seq = 2;
    while (existingTags.has(t)) t = `${n.tag} #${seq++}`;
    existingTags.add(t);
    return { ...n, tag: t };
  });

  let next = raw;
  if (!Array.isArray(cfg.outbounds)) {
    next = patchJsonc(next, ['outbounds'], prepared);
  } else {
    let len = existingObs.length;
    for (const ob of prepared) {
      next = insertJsoncArrayItem(next, ['outbounds'], len++, ob);
    }
  }

  const newTags = prepared.map((n) => n.tag);
  if (attachGroups.length > 0 && newTags.length > 0) {
    const { data: c2 } = parseJsonc<any>(next);
    (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, idx: number) => {
      if (!ob?.tag || !attachGroups.includes(ob.tag) || (ob.type !== 'selector' && ob.type !== 'urltest')) return;
      const curList: string[] = Array.isArray(ob.outbounds) ? [...ob.outbounds] : [];
      const toAdd = newTags.filter((t) => !curList.includes(t));
      if (toAdd.length > 0) {
        next = patchJsonc(next, ['outbounds', idx, 'outbounds'], [...curList, ...toAdd]);
      }
    });
  }
  return next;
}

export function updateInlineNodeInConfig(raw: string, oldTag: string, updated: Record<string, any>): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  const idx = obs.findIndex((o) => o?.tag === oldTag);
  if (idx === -1) return raw;
  let next = patchJsonc(raw, ['outbounds', idx], updated);
  if (updated.tag && updated.tag !== oldTag) {
    const { data: c2 } = parseJsonc<any>(next);
    (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, i: number) => {
      if (Array.isArray(ob?.outbounds) && ob.outbounds.includes(oldTag)) {
        next = patchJsonc(next, ['outbounds', i, 'outbounds'], ob.outbounds.map((t: string) => (t === oldTag ? updated.tag : t)));
      }
    });
  }
  return next;
}

export function removeInlineNodeFromConfig(raw: string, tag: string): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  const idx = obs.findIndex((o) => o?.tag === tag);
  if (idx === -1) return raw;
  let next = patchJsonc(raw, ['outbounds', idx], undefined);
  const { data: c2 } = parseJsonc<any>(next);
  (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, i: number) => {
    if (Array.isArray(ob?.outbounds) && ob.outbounds.includes(tag)) {
      next = patchJsonc(next, ['outbounds', i, 'outbounds'], ob.outbounds.filter((t: string) => t !== tag));
    }
  });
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
