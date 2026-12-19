import { insertJsoncArrayItem, parseJsonc, patchJsonc } from './jsonc';

export interface TailscaleForm {
  tag: string;
  hostname: string;
  stateDirectory: string;
  taildropDirectory: string;
  authKey: string;
  systemInterface: boolean;
  acceptRoutes: boolean;
  tailnetDomain: string;
}

export function upsertTailscaleInConfig(raw: string, opts: TailscaleForm): string {
  const { data: cfg } = parseJsonc<any>(raw);
  if (!cfg) return raw;
  const tag = opts.tag.trim() || 'ts-ep';
  const eps: any[] = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const idx = eps.findIndex((e) => e?.type === 'tailscale');
  const epObj: Record<string, any> = {
    ...(idx >= 0 ? eps[idx] : {}),
    type: 'tailscale',
    tag,
    state_directory: opts.stateDirectory.trim() || '/data/adb/box/sing-box/tailscale',
    hostname: opts.hostname.trim() || 'android-singbox',
    ephemeral: false,
    accept_routes: opts.acceptRoutes,
    system_interface: opts.systemInterface
  };
  if (opts.authKey.trim()) epObj.auth_key = opts.authKey.trim();
  else delete epObj.auth_key;
  if (opts.taildropDirectory.trim()) epObj.taildrop_directory = opts.taildropDirectory.trim();
  else delete epObj.taildrop_directory;
  if (opts.systemInterface) epObj.system_interface_name = epObj.system_interface_name || 'tailscale0';
  else delete epObj.system_interface_name;

  let next = idx >= 0
    ? patchJsonc(raw, ['endpoints', idx], epObj)
    : Array.isArray(cfg.endpoints)
      ? insertJsoncArrayItem(raw, ['endpoints'], eps.length, epObj)
      : patchJsonc(raw, ['endpoints'], [epObj]);

  const { data: c2 } = parseJsonc<any>(next);
  const dnsServers: any[] = Array.isArray(c2?.dns?.servers) ? c2.dns.servers : [];
  if (!dnsServers.some((s) => s?.type === 'tailscale')) {
    next = insertJsoncArrayItem(next, ['dns', 'servers'], dnsServers.length, {
      type: 'tailscale', tag: 'ts-dns', endpoint: tag,
      accept_default_resolvers: false, accept_search_domain: false
    });
  }
  const domain = opts.tailnetDomain.trim();
  const { data: c3 } = parseJsonc<any>(next);
  const dnsRules: any[] = Array.isArray(c3?.dns?.rules) ? c3.dns.rules : [];
  if (domain && !dnsRules.some((r) => r?.server === 'ts-dns')) {
    next = insertJsoncArrayItem(next, ['dns', 'rules'], 0, { domain_suffix: [domain, 'ts.net'], server: 'ts-dns' });
  }
  const routeRules: any[] = Array.isArray(c3?.route?.rules) ? c3.route.rules : [];
  if (!routeRules.some((r) => r?.outbound === tag)) {
    const di = routeRules.findIndex((r) => r?.clash_mode === 'Direct');
    let pos = di >= 0 ? di : Math.min(1, routeRules.length);
    if (domain) {
      next = insertJsoncArrayItem(next, ['route', 'rules'], pos, { domain_suffix: [domain], outbound: tag });
      pos++;
    }
    next = insertJsoncArrayItem(next, ['route', 'rules'], pos, { ip_cidr: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'], outbound: tag });
  }
  return next;
}

export function updateEbpfBypassExclude(raw: string, cidrs: string[]): string {
  const { data: cfg } = parseJsonc<any>(raw);
  const inbounds: any[] = Array.isArray(cfg?.inbounds) ? cfg.inbounds : [];
  const idx = inbounds.findIndex((i) => i?.type === 'ebpf');
  if (idx === -1) return raw;
  let next = patchJsonc(raw, ['inbounds', idx, 'local', 'enabled'], true);
  next = patchJsonc(next, ['inbounds', idx, 'local', 'bypass_exclude'], cidrs);
  return next;
}
