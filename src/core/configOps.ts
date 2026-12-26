import { isRecord, toStringArray } from './analyzerHelpers';
import { outboundTags } from './outboundTypes';
import { allProviderTags, getProviderKey, listProviderEntries, providerKeys, type ProviderKey } from './providerPaths';
import { hasDuplicateInSections, insertJsoncArrayItem, moveJsoncArrayItem, parseJsonc, patchJsonc, patchJsoncMany, removeJsoncArrayItem } from './jsonc';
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

function getGroupProviderKey(ob: any): 'providers' | 'outbound_providers' {
  return ob?.outbound_providers !== undefined && ob?.providers === undefined ? 'outbound_providers' : 'providers';
}

export type ProviderTarget = string | { key: ProviderKey; index: number; tag?: string };

function providerConfig(raw: string) {
  if (hasDuplicateInSections(raw, [...providerKeys, 'outbounds'])) return null;
  return parseJsonc(raw).data;
}

function uniqueProvider(cfg: any, target: ProviderTarget) {
  const entries = listProviderEntries(cfg);
  const entry = typeof target === 'string' ? entries.find(p => p.tag === target)
    : entries.find(p => p.key === target.key && p.index === target.index &&
      (target.tag === undefined || p.tag === target.tag));
  if (entry && !entries.some(p => p !== entry && p.tag === entry.tag)) return entry;
}

export function updateProviderFieldInConfig(raw: string, target: ProviderTarget, field: string, value: unknown) {
  const entry = uniqueProvider(providerConfig(raw), target);
  // A tag rename also requires rewriting group references.
  if (!entry || !field || field === 'tag') return raw;
  return patchJsonc(raw, [entry.key, entry.index, field], value);
}

export function setProviderHealthCheckInConfig(raw: string, target: ProviderTarget, enabled: boolean) {
  const entry = uniqueProvider(providerConfig(raw), target);
  if (!entry) return raw;
  const path = [entry.key, entry.index, 'health_check'];
  if (isRecord(entry.value.health_check)) return patchJsonc(raw, [...path, 'enabled'], enabled);
  return enabled ? patchJsonc(raw, path, {
    enabled, url: 'https://www.gstatic.com/generate_204', interval: '1h0m0s', timeout: '10s'
  }) : raw;
}

function setGroupSources(raw: string, ob: any, idx: number, tags: string[] | true) {
  const base = ['outbounds', idx];
  let next = patchJsonc(raw, [...base, 'use_all_providers'], tags === true ? true : undefined);
  for (const key of providerKeys) {
    const keep = tags !== true && tags.length && key === getGroupProviderKey(ob);
    if (keep || ob[key] !== undefined) next = patchJsonc(next, [...base, key], keep ? tags : undefined);
  }
  return next;
}

export function setGroupUseAllProviders(raw: string, groupTag: string, enabled: boolean, splitByField = false) {
  const cfg = providerConfig(raw);
  const groups = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  const idx = groups.findIndex((o: any) => o?.tag === groupTag && ['selector', 'urltest'].includes(o.type));
  if (idx < 0 || !!groups[idx].use_all_providers === enabled || groups.some((o: any, i: number) => i !== idx && o?.tag === groupTag)) return raw;
  const tags = allProviderTags(cfg);
  if (!tags.length) return raw;
  if (!splitByField) return setGroupSources(raw, groups[idx], idx, enabled ? true : tags);
  // The editor keeps each source in its original provider field when expanding "all".
  const base = ['outbounds', idx];
  const entries = listProviderEntries(cfg);
  return patchJsoncMany(raw, [
    { path: [...base, 'use_all_providers'], value: enabled || undefined },
    ...providerKeys.flatMap(key => {
      const list = entries.filter(e => e.key === key).map(e => e.tag);
      const value = !enabled && list.length ? list : undefined;
      return value || groups[idx][key] !== undefined ? [{ path: [...base, key], value }] : [];
    })
  ]);
}

export function isGroupUsingProvider(ob: any, providerTag: string): boolean {
  if (!ob || (ob.type !== 'selector' && ob.type !== 'urltest')) return false;
  if (ob.use_all_providers) return true;
  return providerKeys.some(k => toStringArray(ob[k]).includes(providerTag));
}

function unbind(raw: string, cfg: any, idx: number, tag: string, available: Set<string>, deleting: boolean): string | null {
  const ob = cfg.outbounds[idx];
  if (!isGroupUsingProvider(ob, tag)) return raw;
  const base = ['outbounds', idx];
  const all = ob.use_all_providers && deleting && available.size > 0;
  const split = ob.use_all_providers && !deleting;
  let next = split ? setGroupSources(raw, ob, idx, [...available]) : raw;
  if (ob.use_all_providers && deleting && !all) next = patchJsonc(next, [...base, 'use_all_providers'], undefined);
  let dynamic = all || (split && available.size > 0);
  for (const key of providerKeys) {
    if (split) break;
    const prev = toStringArray(ob[key]);
    const keep = prev.filter(t => t !== tag);
    if (keep.some(t => available.has(t))) dynamic = true;
    if (prev.includes(tag)) next = patchJsonc(next, [...base, key], keep.length ? keep : undefined);
  }
  if (!dynamic) {
    const members = toStringArray(ob.outbounds);
    if (!members.length) {
      const fallback = findFallbackDirectTag(cfg.outbounds, ob.tag);
      if (!fallback) return null;
      members.push(fallback);
      next = patchJsonc(next, [...base, 'outbounds'], members);
    }
    if (ob.default && !members.includes(ob.default)) next = patchJsonc(next, [...base, 'default'], undefined);
  }
  return next;
}

export function setProviderGroupBinding(raw: string, providerTag: string, groupTag: string, bound: boolean): string {
  const cfg = providerConfig(raw);
  if (!cfg || !Array.isArray(cfg.outbounds) || !providerTag || !groupTag) return raw;

  const matches = listProviderEntries(cfg).filter(p => p.tag === providerTag);
  if (matches.length > 1 || (bound && !matches.length)) return raw;

  const idx = cfg.outbounds.findIndex((o: any) => o?.tag === groupTag && (o?.type === 'selector' || o?.type === 'urltest'));
  if (idx === -1 || cfg.outbounds.some((o: any, i: number) => i !== idx && o?.tag === groupTag)) return raw;

  const ob = cfg.outbounds[idx];
  const gKey = getGroupProviderKey(ob);
  const curList = toStringArray(ob[gKey]);

  if (bound) {
    if (isGroupUsingProvider(ob, providerTag)) return raw;
    return Array.isArray(ob[gKey])
      ? insertJsoncArrayItem(raw, ['outbounds', idx, gKey], curList.length, providerTag)
      : patchJsonc(raw, ['outbounds', idx, gKey], [...curList, providerTag]);
  }

  const available = new Set(allProviderTags(cfg).filter(t => t !== providerTag));
  return unbind(raw, cfg, idx, providerTag, available, false) ?? raw;
}

export function addProviderToConfig(
  raw: string,
  prov: Record<string, any>,
  attachGroups: string[],
  enforceExactSelection = true
): string {
  const cfg = providerConfig(raw);
  if (!cfg || typeof prov?.tag !== 'string' || !prov.tag.trim()) return raw;
  const matches = listProviderEntries(cfg).filter(p => p.tag === prov.tag);
  if (matches.length > 1) return raw;
  const pKey = matches[0]?.key ?? getProviderKey(cfg);
  const provs: any[] = Array.isArray(cfg[pKey]) ? cfg[pKey] : [];
  const existsIdx = matches[0]?.index ?? -1;
  let next = raw;
  if (existsIdx !== -1) {
    const prior = provs[existsIdx];
    if (prov.type && prior.type && prov.type !== prior.type) {
      const health = prior.health_check ? { health_check: prior.health_check } : {};
      next = patchJsonc(raw, [pKey, existsIdx], { ...health, ...prov });
    } else {
      for (const [field, value] of Object.entries(prov)) {
        if (prior[field] !== value) next = patchJsonc(next, [pKey, existsIdx, field], value);
      }
    }
  } else {
    if (cfg[pKey] !== undefined && !Array.isArray(cfg[pKey])) return raw;
    next = insertJsoncArrayItem(raw, [pKey], provs.length, prov);
    if (next === raw) return raw;
  }

  const { data: c2 } = parseJsonc<any>(next);
  const groups: string[] = (Array.isArray(c2?.outbounds) ? c2.outbounds : [])
    .filter((o: any) => o?.tag && (o?.type === 'selector' || o?.type === 'urltest'))
    .map((o: any) => String(o.tag));

  const selectedSet = new Set(attachGroups);
  if (new Set(groups).size !== groups.length) return raw;
  for (const gTag of groups) {
    if (selectedSet.has(gTag)) next = setProviderGroupBinding(next, String(prov.tag), gTag, true);
    else if (enforceExactSelection) next = setProviderGroupBinding(next, String(prov.tag), gTag, false);
  }
  return next;
}

export function removeProviderFromConfig(raw: string, target: ProviderTarget | number, expectedTag?: string): string {
  const cfg = providerConfig(raw);
  const entry = uniqueProvider(cfg, typeof target === 'number' ? expectedTag ?? '' : target);
  if (!entry || (typeof target === 'number' && target !== entry.index) ||
      (expectedTag !== undefined && entry.tag !== expectedTag)) return raw;
  const { key, index: idx, tag } = entry;
  const available = new Set(allProviderTags(cfg).filter(t => t !== tag));
  let next = removeJsoncArrayItem(raw, [key], idx);
  if (next === raw) return raw;
  if (Array.isArray(cfg.outbounds)) {
    for (let i = 0; i < cfg.outbounds.length; i++) {
      const changed = unbind(next, cfg, i, tag, available, true);
      if (changed === null) return raw;
      next = changed;
    }
  }
  return next;
}

export function addOutboundGroupToConfig(raw: string, group: Record<string, any>): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  const tag = typeof group.tag === 'string' ? group.tag.trim() : '';
  if (!tag || outboundTags(cfg).has(tag)) return raw;
  return insertJsoncArrayItem(raw, ['outbounds'], obs.length, { ...group, tag });
}

export function removeOutboundGroupFromConfig(raw: string, idx: number): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  if (idx < 0 || idx >= obs.length) return raw;
  const removedTag = String(obs[idx]?.tag || '');
  return cleanOutboundReferencesAfterDelete(removeJsoncArrayItem(raw, ['outbounds'], idx), removedTag, raw);
}

export function renameOutboundGroupInConfig(raw: string, idx: number, newTagRaw: string): string {
  const newTag = newTagRaw.trim();
  if (!newTag) return raw;
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  if (idx < 0 || idx >= obs.length) return raw;
  const oldTag = String(obs[idx]?.tag || '');
  if (!oldTag || oldTag === newTag || outboundTags(cfg).has(newTag)) return raw;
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
  const cfg = providerConfig(raw);
  if (!cfg || !Array.isArray(cfg.outbounds)) return raw;
  let next = raw;

  const existingTags = outboundTags(cfg);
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

  const entries = listProviderEntries(cfg);
  if (new Set(entries.map(p => p.tag)).size !== entries.length) return raw;
  for (const { key, index, value } of entries) {
    if (isRecord(value.health_check) && value.health_check.enabled !== false) {
      next = patchJsonc(next, [key, index, 'health_check', 'enabled'], false);
    }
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
