import { insertJsoncArrayItem, moveJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem } from './jsonc';
import {
  cleanOutboundReferencesAfterDelete,
  findFallbackDirectTag,
  propagateOutboundTagRename
} from './inlineNodeOps';

export {
  addInlineNodesToConfig,
  batchUpdateInlineNodesInConfig,
  removeInlineNodeFromConfig,
  updateInlineNodeInConfig
} from './inlineNodeOps';

function getProviderKey(cfg: any): 'providers' | 'outbound_providers' {
  return !Array.isArray(cfg?.providers) && Array.isArray(cfg?.outbound_providers) ? 'outbound_providers' : 'providers';
}

function getGroupProviderKey(ob: any): 'providers' | 'outbound_providers' {
  return Array.isArray(ob?.outbound_providers) && !Array.isArray(ob?.providers) ? 'outbound_providers' : 'providers';
}

export function isGroupUsingProvider(ob: any, providerTag: string): boolean {
  if (!ob || (ob.type !== 'selector' && ob.type !== 'urltest')) return false;
  if (ob.use_all_providers) return true;
  const gKey = getGroupProviderKey(ob);
  return Array.isArray(ob[gKey]) && ob[gKey].includes(providerTag);
}

export function setProviderGroupBinding(raw: string, providerTag: string, groupTag: string, bound: boolean): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg || !Array.isArray(cfg.outbounds) || !providerTag || !groupTag) return raw;

  const pKey = getProviderKey(cfg);
  const allProvTags: string[] = (Array.isArray(cfg[pKey]) ? cfg[pKey] : [])
    .map((p: any) => String(p?.tag || '').trim())
    .filter(Boolean);
  if (!allProvTags.includes(providerTag)) allProvTags.push(providerTag);

  const idx = cfg.outbounds.findIndex((o: any) => o?.tag === groupTag && (o?.type === 'selector' || o?.type === 'urltest'));
  if (idx === -1) return raw;

  const ob = cfg.outbounds[idx];
  const gKey = getGroupProviderKey(ob);
  const curList: string[] = Array.isArray(ob[gKey]) ? [...ob[gKey]] : [];

  if (bound) {
    if (ob.use_all_providers || curList.includes(providerTag)) return raw;
    return Array.isArray(ob[gKey])
      ? insertJsoncArrayItem(raw, ['outbounds', idx, gKey], curList.length, providerTag)
      : patchJsonc(raw, ['outbounds', idx, gKey], [providerTag]);
  }

  let next = raw;
  const fallbackTag = findFallbackDirectTag(cfg.outbounds, groupTag);
  const fallbackDirect = fallbackTag ? [fallbackTag] : [];
  if (ob.use_all_providers) {
    const remaining = allProvTags.filter((t) => t !== providerTag);
    next = patchJsonc(next, ['outbounds', idx, 'use_all_providers'], undefined);
    const hasStaticObs = Array.isArray(ob.outbounds) && ob.outbounds.length > 0;
    if (remaining.length > 0) {
      next = patchJsonc(next, ['outbounds', idx, gKey], remaining);
    } else {
      next = patchJsonc(next, ['outbounds', idx, gKey], undefined);
      if (!hasStaticObs && fallbackDirect.length > 0) {
        next = patchJsonc(next, ['outbounds', idx, 'outbounds'], fallbackDirect);
      }
    }
    return next;
  }

  if (curList.includes(providerTag)) {
    const remaining = curList.filter((t) => t !== providerTag);
    const hasStaticObs = Array.isArray(ob.outbounds) && ob.outbounds.length > 0;
    next = patchJsonc(next, ['outbounds', idx, gKey], remaining.length > 0 ? remaining : undefined);
    if (remaining.length === 0 && !hasStaticObs && fallbackDirect.length > 0) {
      next = patchJsonc(next, ['outbounds', idx, 'outbounds'], fallbackDirect);
    }
  }
  return next;
}

export function addProviderToConfig(
  raw: string,
  prov: Record<string, any>,
  attachGroups: string[],
  enforceExactSelection = true
): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg || !prov?.tag) return raw;
  const pKey = getProviderKey(cfg);
  const provs: any[] = Array.isArray(cfg[pKey]) ? cfg[pKey] : [];
  const existsIdx = provs.findIndex((p) => p?.tag === prov.tag);
  const replacedProv = existsIdx !== -1
    ? {
        ...(provs[existsIdx]?.health_check && !prov.health_check ? { health_check: provs[existsIdx].health_check } : {}),
        ...prov
      }
    : prov;
  let next = existsIdx !== -1
    ? patchJsonc(raw, [pKey, existsIdx], replacedProv)
    : Array.isArray(cfg[pKey])
      ? insertJsoncArrayItem(raw, [pKey], provs.length, prov)
      : patchJsonc(raw, [pKey], [prov]);

  const { data: c2 } = parseJsonc<any>(next);
  const groups: string[] = (Array.isArray(c2?.outbounds) ? c2.outbounds : [])
    .filter((o: any) => o?.tag && (o?.type === 'selector' || o?.type === 'urltest'))
    .map((o: any) => String(o.tag));

  const selectedSet = new Set(attachGroups);
  for (const gTag of groups) {
    if (selectedSet.has(gTag)) next = setProviderGroupBinding(next, String(prov.tag), gTag, true);
    else if (enforceExactSelection) next = setProviderGroupBinding(next, String(prov.tag), gTag, false);
  }
  return next;
}

export function removeProviderFromConfig(raw: string, idx: number, tag: string): string {
  const { data: c0 } = parseJsonc<any>(raw);
  const pKey = getProviderKey(c0);
  let next = removeJsoncArrayItem(raw, [pKey], idx);
  const { data: cfg } = parseJsonc<any>(next);
  if (Array.isArray(cfg?.outbounds)) {
    cfg.outbounds.forEach((ob: any, i: number) => {
      const fb = findFallbackDirectTag(cfg.outbounds, ob?.tag);
      for (const gKey of ['providers', 'outbound_providers'] as const) {
        if (Array.isArray(ob?.[gKey]) && ob[gKey].includes(tag)) {
          const f = ob[gKey].filter((p: string) => p !== tag);
          next = patchJsonc(next, ['outbounds', i, gKey], f.length ? f : undefined);
          const hasStaticObs = Array.isArray(ob.outbounds) && ob.outbounds.length > 0;
          if (f.length === 0 && !ob.use_all_providers && !hasStaticObs && fb) {
            next = patchJsonc(next, ['outbounds', i, 'outbounds'], [fb]);
          }
        }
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
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  if (idx < 0 || idx >= obs.length) return raw;
  const removedTag = String(obs[idx]?.tag || '');
  return cleanOutboundReferencesAfterDelete(removeJsoncArrayItem(raw, ['outbounds'], idx), removedTag);
}

export function renameOutboundGroupInConfig(raw: string, idx: number, newTagRaw: string): string {
  const newTag = newTagRaw.trim();
  if (!newTag) return raw;
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  if (idx < 0 || idx >= obs.length) return raw;
  const oldTag = String(obs[idx]?.tag || '');
  if (!oldTag || oldTag === newTag || obs.some((o, i) => i !== idx && o?.tag === newTag)) return raw;
  return propagateOutboundTagRename(patchJsonc(raw, ['outbounds', idx, 'tag'], newTag), oldTag, newTag);
}

export function convertOutboundGroupTypeInConfig(raw: string, idx: number, targetType: 'selector' | 'urltest'): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  const ob = obs[idx];
  if (!ob || (ob.type !== 'selector' && ob.type !== 'urltest') || ob.type === targetType) return raw;

  if (targetType === 'selector') {
    const nextObj: Record<string, any> = { ...ob, type: 'selector' };
    delete nextObj.url;
    delete nextObj.interval;
    delete nextObj.tolerance;
    delete nextObj.idle_timeout;
    if (nextObj.interrupt_exist_connections === undefined) nextObj.interrupt_exist_connections = true;
    return patchJsonc(raw, ['outbounds', idx], nextObj);
  }

  const nextObj: Record<string, any> = {
    ...ob,
    type: 'urltest',
    url: ob.url || 'https://www.gstatic.com/generate_204',
    interval: ob.interval || '10m',
    tolerance: ob.tolerance ?? 50,
    idle_timeout: ob.idle_timeout || '30m0s'
  };
  delete nextObj.default;
  return patchJsonc(raw, ['outbounds', idx], nextObj);
}

export function convertRegionalGroupsToManualInConfig(raw: string): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg || !Array.isArray(cfg.outbounds)) return raw;
  let next = raw;

  const existingTags = new Set(cfg.outbounds.map((o: any) => String(o?.tag || '')));
  cfg.outbounds.forEach((o: any, idx: number) => {
    if (o?.type === 'urltest' && typeof o.include === 'string' && o.include.trim()) {
      next = convertOutboundGroupTypeInConfig(next, idx, 'selector');
      if (typeof o.tag === 'string' && /-Auto$/i.test(o.tag)) {
        const cleanTag = o.tag.replace(/-Auto$/i, '');
        if (cleanTag && !existingTags.has(cleanTag)) {
          existingTags.delete(o.tag);
          existingTags.add(cleanTag);
          next = renameOutboundGroupInConfig(next, idx, cleanTag);
        }
      }
    }
  });

  const { data: c2 } = parseJsonc<any>(next);
  const pKey = getProviderKey(c2);
  if (Array.isArray(c2?.[pKey])) {
    c2[pKey].forEach((p: any, pIdx: number) => {
      if (p?.health_check && p.health_check.enabled !== false) {
        next = patchJsonc(next, [pKey, pIdx, 'health_check', 'enabled'], false);
      }
    });
  }
  return next;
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
  return removeJsoncArrayItem(raw, ['route', 'rules'], idx);
}

export function addDnsRuleToConfig(raw: string, rule: Record<string, any>, insertIdx?: number): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const rules: any[] = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  const pos = insertIdx !== undefined && insertIdx >= 0 && insertIdx <= rules.length ? insertIdx : rules.length;
  return insertJsoncArrayItem(raw, ['dns', 'rules'], pos, rule);
}

export function moveDnsRuleInConfig(raw: string, fromIdx: number, toIdx: number): string {
  return moveJsoncArrayItem(raw, ['dns', 'rules'], fromIdx, toIdx);
}

export function removeDnsRuleFromConfig(raw: string, idx: number): string {
  return removeJsoncArrayItem(raw, ['dns', 'rules'], idx);
}
