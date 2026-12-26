import { outboundReferences } from './analyzerRefs';
import { insertJsoncArrayItems, parseJsonc, patchJsonc, removeJsoncArrayItem } from './jsonc';
import { isRecord, toStringArray } from './analyzerHelpers';
import { outboundTags, tagAllocator } from './outboundTypes';

// Fallback candidates are terminal nodes only. No path can lead from such a
// candidate back to the group being repaired, even through a dialer detour.
export function findFallbackDirectTag(outbounds: any[], excludeTag?: string): string | undefined {
  const leaves = outbounds.filter(o => typeof o?.tag === 'string' && o.tag && o.tag !== excludeTag
    && o.type && !['selector', 'urltest', 'dns', 'block'].includes(o.type)
    && !o.detour && !o.outbounds);
  return (leaves.find(o => o.type === 'direct') ?? leaves[0])?.tag;
}

function rewrite(raw: string, renames: Map<string, string>, removed: Set<string>, original: string): string {
  if (!renames.size && !removed.size) return raw;
  const { data: cfg } = parseJsonc(raw);
  if (!cfg) return original;
  const fallback = findFallbackDirectTag(Array.isArray(cfg.outbounds) ? cfg.outbounds : []);
  const providers = new Set<string>();
  for (const key of ['providers', 'outbound_providers']) {
    if (Array.isArray(cfg[key])) for (const p of cfg[key]) if (p?.tag) providers.add(p.tag);
  }
  let next = raw;
  for (const { path, owner, key, tags } of outboundReferences(cfg)) {
    if (!tags.some(t => renames.has(t) || removed.has(t))) continue;
    const list = Array.isArray(owner[key]);
    const kept = tags.filter(t => !removed.has(t)).map(t => renames.get(t) ?? t);
    if (kept.length === 0) {
      const dynamic = (owner.use_all_providers && providers.size) ||
        [...toStringArray(owner.providers), ...toStringArray(owner.outbound_providers)].some(p => providers.has(p));
      if ((key === 'outbounds' && !dynamic) || key === 'outbound' || key === 'final') {
        if (!fallback) return original;
        kept.push(fallback);
      }
    }
    if (list && kept.length && tags.length === kept.length && !tags.some(t => removed.has(t))) {
      tags.forEach((t, i) => {
        if (kept[i] !== t) next = patchJsonc(next, [...path, i], kept[i]);
      });
    } else {
      next = patchJsonc(next, path, list && kept.length ? kept : kept[0]);
    }
  }
  return next;
}

export function propagateOutboundTagRename(raw: string, oldTag: string, newTag: string): string {
  if (!oldTag || !newTag || oldTag === newTag) return raw;
  return rewrite(raw, new Map([[oldTag, newTag]]), new Set(), raw);
}

export function cleanOutboundReferencesAfterDelete(raw: string, removedTag: string, original = raw): string {
  return removedTag ? rewrite(raw, new Map(), new Set([removedTag]), original) : raw;
}

export function addInlineNodesToConfig(raw: string, nodes: Record<string, any>[], attachGroups: string[]): string {
  const { data: cfg } = parseJsonc(raw);
  if (!isRecord(cfg) || !nodes.length) return raw;
  const obs: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const allocate = tagAllocator(outboundTags(cfg));
  const prepared = nodes.map(n => ({ ...n, tag: allocate(String(n.tag || n.type || 'node')) }));
  const groups = new Set(attachGroups);
  let next = raw;
  obs.forEach((ob, i) => {
    if (!groups.has(ob?.tag) || !['selector', 'urltest'].includes(ob?.type)) return;
    const current = new Set(toStringArray(ob.outbounds));
    const added = prepared.map(n => n.tag).filter(t => !current.has(t));
    const path = ['outbounds', i, 'outbounds'];
    next = Array.isArray(ob.outbounds)
      ? insertJsoncArrayItems(next, path, ob.outbounds.length, added)
      : patchJsonc(next, path, [...current, ...added]);
  });
  return insertJsoncArrayItems(next, ['outbounds'], obs.length, prepared);
}

export function updateInlineNodeInConfig(raw: string, oldTag: string, updated: Record<string, any>): string {
  const { data: cfg } = parseJsonc(raw);
  const idx = Array.isArray(cfg?.outbounds) ? cfg.outbounds.findIndex((o: any) => o?.tag === oldTag) : -1;
  const tag = typeof updated?.tag === 'string' ? updated.tag.trim() : '';
  if (idx < 0 || !tag || (tag !== oldTag && outboundTags(cfg).has(tag))) return raw;
  const next = patchJsonc(raw, ['outbounds', idx], { ...updated, tag });
  return propagateOutboundTagRename(next, oldTag, tag);
}

export function removeInlineNodeFromConfig(raw: string, tag: string): string {
  const { data: cfg } = parseJsonc(raw);
  const idx = Array.isArray(cfg?.outbounds) ? cfg.outbounds.findIndex((o: any) => o?.tag === tag) : -1;
  if (idx < 0) return raw;
  return cleanOutboundReferencesAfterDelete(removeJsoncArrayItem(raw, ['outbounds'], idx), tag, raw);
}

export function batchUpdateInlineNodesInConfig(
  raw: string,
  oldInlineTags: string[],
  nextNodes: Record<string, any>[],
  renameMap?: Record<string, string>
): string {
  const { data: cfg } = parseJsonc(raw);
  if (!cfg || !Array.isArray(cfg.outbounds)) return raw;
  const old = new Set(oldInlineTags);
  const indices: number[] = [];
  cfg.outbounds.forEach((o: any, i: number) => { if (old.has(o?.tag)) indices.push(i); });
  const allocate = tagAllocator(outboundTags(cfg, new Set(indices)));
  const assigned = new Map<string, string>();
  const prepared = nextNodes.map(n => {
    const requested = String(n.tag || 'node').trim();
    const tag = allocate(requested);
    if (!assigned.has(requested)) assigned.set(requested, tag);
    return { ...n, tag };
  });
  const renames = new Map<string, string>();
  const removed = new Set<string>();
  for (const i of indices) {
    const tag = cfg.outbounds[i].tag;
    const desired = renameMap && Object.hasOwn(renameMap, tag) ? renameMap[tag] : tag;
    const dest = assigned.get(desired);
    if (!dest) removed.add(tag);
    else if (dest !== tag) renames.set(tag, dest);
  }
  let next = raw;
  indices.forEach((idx, i) => {
    if (i < prepared.length && JSON.stringify(cfg.outbounds[idx]) !== JSON.stringify(prepared[i])) {
      next = patchJsonc(next, ['outbounds', idx], prepared[i]);
    }
  });
  for (let i = indices.length - 1; i >= prepared.length; i--) {
    next = removeJsoncArrayItem(next, ['outbounds'], indices[i]);
  }
  next = insertJsoncArrayItems(next, ['outbounds'], cfg.outbounds.length, prepared.slice(indices.length));
  return rewrite(next, renames, removed, raw);
}
