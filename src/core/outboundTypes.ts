// Tiny shared constant kept out of the subscription converters so the first screen does not pull them in.
export const PROXY_OUTBOUND_TYPES = new Set([
  'vless', 'vmess', 'trojan', 'shadowsocks', 'shadowsocksr',
  'hysteria', 'hysteria2', 'tuic', 'anytls', 'wireguard',
  'ssh', 'socks', 'http', 'shadowtls', 'tor', 'naive'
]);

export function outboundTags(cfg: any, skip: Set<number> = new Set()): Set<string> {
  const tags = new Set<string>();
  if (Array.isArray(cfg?.outbounds)) cfg.outbounds.forEach((ob: any, i: number) => {
    if (!skip.has(i) && typeof ob?.tag === 'string') tags.add(ob.tag);
  });
  if (Array.isArray(cfg?.endpoints)) for (const ep of cfg.endpoints) {
    if (typeof ep?.tag === 'string') tags.add(ep.tag);
  }
  return tags;
}

export function tagAllocator(used = new Set<string>()) {
  const sequence = new Map<string, number>();
  return (name: string) => {
    const base = name.trim() || 'node';
    let tag = base, n = sequence.get(base) ?? 2;
    while (used.has(tag)) tag = base + ' #' + n++;
    sequence.set(base, n);
    used.add(tag);
    return tag;
  };
}
