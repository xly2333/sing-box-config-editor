import { insertJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem } from './jsonc';
import { dedupOutbounds } from './subConvert';

export function findFallbackDirectTag(outbounds: any[], excludeTag?: string): string | undefined {
  const directOb = outbounds.find((o: any) => o?.type === 'direct' && typeof o?.tag === 'string' && o.tag && o.tag !== excludeTag);
  if (directOb) return String(directOb.tag);
  const byName = outbounds.find((o: any) => o?.tag === 'direct' && o.tag !== excludeTag);
  if (byName) return 'direct';
  const anyOther = outbounds.find((o: any) => typeof o?.tag === 'string' && o.tag && o.tag !== excludeTag);
  return anyOther ? String(anyOther.tag) : undefined;
}

export function propagateOutboundTagRename(raw: string, oldTag: string, newTag: string): string {
  if (!oldTag || !newTag || oldTag === newTag) return raw;
  let next = raw;
  const { data: cfg } = parseJsonc<any>(next);
  if (!cfg) return next;

  (Array.isArray(cfg.outbounds) ? cfg.outbounds : []).forEach((ob: any, i: number) => {
    if (Array.isArray(ob?.outbounds) && ob.outbounds.includes(oldTag)) {
      next = patchJsonc(next, ['outbounds', i, 'outbounds'], ob.outbounds.map((t: string) => (t === oldTag ? newTag : t)));
    }
    if (ob?.default === oldTag) next = patchJsonc(next, ['outbounds', i, 'default'], newTag);
    if (ob?.detour === oldTag) next = patchJsonc(next, ['outbounds', i, 'detour'], newTag);
  });

  if (cfg.route?.final === oldTag) next = patchJsonc(next, ['route', 'final'], newTag);
  if (Array.isArray(cfg.route?.rules)) {
    cfg.route.rules.forEach((r: any, i: number) => {
      if (r?.outbound === oldTag) next = patchJsonc(next, ['route', 'rules', i, 'outbound'], newTag);
    });
  }
  if (Array.isArray(cfg.route?.rule_set)) {
    cfg.route.rule_set.forEach((rs: any, i: number) => {
      if (rs?.download_detour === oldTag) next = patchJsonc(next, ['route', 'rule_set', i, 'download_detour'], newTag);
    });
  }
  if (Array.isArray(cfg.dns?.servers)) {
    cfg.dns.servers.forEach((s: any, i: number) => {
      if (s?.detour === oldTag) next = patchJsonc(next, ['dns', 'servers', i, 'detour'], newTag);
    });
  }
  if (Array.isArray(cfg.http_clients)) {
    cfg.http_clients.forEach((hc: any, i: number) => {
      if (hc?.detour === oldTag) next = patchJsonc(next, ['http_clients', i, 'detour'], newTag);
    });
  }
  if (Array.isArray(cfg.endpoints)) {
    cfg.endpoints.forEach((ep: any, i: number) => {
      if (ep?.detour === oldTag) next = patchJsonc(next, ['endpoints', i, 'detour'], newTag);
    });
  }
  return next;
}

export function cleanOutboundReferencesAfterDelete(raw: string, removedTag: string): string {
  if (!removedTag) return raw;
  let next = raw;
  const { data: cfg } = parseJsonc<any>(next);
  if (!cfg || !Array.isArray(cfg.outbounds)) return next;

  cfg.outbounds.forEach((ob: any, i: number) => {
    const fallbackDirect = findFallbackDirectTag(cfg.outbounds, ob?.tag);
    if (Array.isArray(ob?.outbounds) && ob.outbounds.includes(removedTag)) {
      const filtered = ob.outbounds.filter((t: string) => t !== removedTag);
      const hasProviders = Boolean(ob.use_all_providers || (Array.isArray(ob.providers) && ob.providers.length) || (Array.isArray(ob.outbound_providers) && ob.outbound_providers.length));
      const safeList = filtered.length > 0 ? filtered : (hasProviders ? undefined : (fallbackDirect ? [fallbackDirect] : []));
      next = patchJsonc(next, ['outbounds', i, 'outbounds'], safeList);
    }
    if (ob?.default === removedTag) next = patchJsonc(next, ['outbounds', i, 'default'], undefined);
    if (ob?.detour === removedTag) next = patchJsonc(next, ['outbounds', i, 'detour'], undefined);
  });

  const routeFallback = findFallbackDirectTag(cfg.outbounds);
  if (cfg.route?.final === removedTag && routeFallback) {
    const firstSel = cfg.outbounds.find((o: any) => o?.type === 'selector' && o?.tag);
    next = patchJsonc(next, ['route', 'final'], firstSel?.tag || routeFallback);
  }
  return next;
}

export function addInlineNodesToConfig(raw: string, nodes: Record<string, any>[], attachGroups: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg || !nodes.length) return raw;
  const existingObs: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const existingTags = new Set(existingObs.map((o) => String(o?.tag || '')));
  const prepared = dedupOutbounds(nodes).map((n) => {
    const baseTag = String(n.tag || 'node');
    let t = baseTag;
    let seq = 2;
    while (existingTags.has(t)) t = `${baseTag} #${seq++}`;
    existingTags.add(t);
    return { ...n, tag: t };
  });

  let next = raw;
  if (!Array.isArray(cfg.outbounds)) {
    next = patchJsonc(next, ['outbounds'], prepared);
  } else {
    let len = existingObs.length;
    for (const ob of prepared) next = insertJsoncArrayItem(next, ['outbounds'], len++, ob);
  }

  const newTags = prepared.map((n) => n.tag);
  if (attachGroups.length > 0 && newTags.length > 0) {
    const { data: c2 } = parseJsonc<any>(next);
    (Array.isArray(c2?.outbounds) ? c2.outbounds : []).forEach((ob: any, idx: number) => {
      if (!ob?.tag || !attachGroups.includes(ob.tag) || (ob.type !== 'selector' && ob.type !== 'urltest')) return;
      const curList: string[] = Array.isArray(ob.outbounds) ? [...ob.outbounds] : [];
      const toAdd = newTags.filter((t) => !curList.includes(t));
      if (toAdd.length > 0) next = patchJsonc(next, ['outbounds', idx, 'outbounds'], [...curList, ...toAdd]);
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
    next = propagateOutboundTagRename(next, oldTag, String(updated.tag));
  }
  return next;
}

export function removeInlineNodeFromConfig(raw: string, tag: string): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const obs: any[] = Array.isArray(cfg?.outbounds) ? cfg.outbounds : [];
  const idx = obs.findIndex((o) => o?.tag === tag);
  if (idx === -1) return raw;
  return cleanOutboundReferencesAfterDelete(removeJsoncArrayItem(raw, ['outbounds'], idx), tag);
}

export function batchUpdateInlineNodesInConfig(
  raw: string,
  oldInlineTags: string[],
  nextNodes: Record<string, any>[],
  renameMap?: Record<string, string>
): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg || !Array.isArray(cfg.outbounds)) return raw;

  const oldTagSet = new Set(oldInlineTags);
  const inlineIndices: number[] = [];
  cfg.outbounds.forEach((o: any, idx: number) => {
    if (o && typeof o === 'object' && typeof o.tag === 'string' && oldTagSet.has(o.tag)) {
      inlineIndices.push(idx);
    }
  });

  const nonInlineTags = new Set(
    cfg.outbounds
      .filter((_: any, i: number) => !inlineIndices.includes(i))
      .map((o: any) => String(o?.tag || ''))
      .filter(Boolean)
  );
  const usedTags = new Set(nonInlineTags);
  const safeRename: Record<string, string> = { ...(renameMap || {}) };
  const prepared = nextNodes.map((n) => {
    const orig = String(n.tag || 'node').trim() || 'node';
    let t = orig;
    let seq = 2;
    while (usedTags.has(t)) t = `${orig} #${seq++}`;
    usedTags.add(t);
    if (t !== orig) {
      for (const [k, v] of Object.entries(safeRename)) {
        if (v === orig) safeRename[k] = t;
      }
    }
    return { ...n, tag: t };
  });

  let next = raw;
  const minLen = Math.min(inlineIndices.length, prepared.length);
  for (let i = 0; i < minLen; i++) {
    next = patchJsonc(next, ['outbounds', inlineIndices[i]], prepared[i]);
  }
  if (inlineIndices.length > prepared.length) {
    for (let i = inlineIndices.length - 1; i >= prepared.length; i--) {
      next = removeJsoncArrayItem(next, ['outbounds'], inlineIndices[i]);
    }
  } else if (prepared.length > inlineIndices.length) {
    const { data: cNow } = parseJsonc<any>(next);
    let len = Array.isArray(cNow?.outbounds) ? cNow.outbounds.length : 0;
    for (let i = inlineIndices.length; i < prepared.length; i++) {
      next = insertJsoncArrayItem(next, ['outbounds'], len++, prepared[i]);
    }
  }

  const effectiveRenames = Object.entries(safeRename).filter(([o, n]) => o && n && o !== n);
  if (effectiveRenames.length > 0) {
    const rMap = new Map(effectiveRenames);
    const { data: c2 } = parseJsonc<any>(next);
    if (c2) {
      const mapTag = (t: string) => rMap.get(t) ?? t;
      (Array.isArray(c2.outbounds) ? c2.outbounds : []).forEach((ob: any, i: number) => {
        if (Array.isArray(ob?.outbounds) && ob.outbounds.some((t: string) => rMap.has(t))) {
          next = patchJsonc(next, ['outbounds', i, 'outbounds'], Array.from(new Set(ob.outbounds.map(mapTag))));
        }
        if (typeof ob?.default === 'string' && rMap.has(ob.default)) {
          next = patchJsonc(next, ['outbounds', i, 'default'], mapTag(ob.default));
        }
        if (typeof ob?.detour === 'string' && rMap.has(ob.detour)) {
          next = patchJsonc(next, ['outbounds', i, 'detour'], mapTag(ob.detour));
        }
      });
      if (typeof c2.route?.final === 'string' && rMap.has(c2.route.final)) {
        next = patchJsonc(next, ['route', 'final'], mapTag(c2.route.final));
      }
      if (Array.isArray(c2.route?.rules)) {
        c2.route.rules.forEach((r: any, i: number) => {
          if (typeof r?.outbound === 'string' && rMap.has(r.outbound)) {
            next = patchJsonc(next, ['route', 'rules', i, 'outbound'], mapTag(r.outbound));
          }
        });
      }
    }
  }

  const keptTags = new Set(prepared.map((n) => String(n.tag)));
  const renamedOlds = new Set(effectiveRenames.map(([o]) => o));
  for (const oldTag of oldInlineTags) {
    if (!keptTags.has(oldTag) && !renamedOlds.has(oldTag)) {
      next = cleanOutboundReferencesAfterDelete(next, oldTag);
    }
  }
  return next;
}
