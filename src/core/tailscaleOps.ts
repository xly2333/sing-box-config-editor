import { parseJsonc, patchJsonc } from './jsonc';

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
      ? patchJsonc(raw, ['endpoints', eps.length], epObj)
      : patchJsonc(raw, ['endpoints'], [epObj]);

  // Ensure ts-dns server exists when first enabling Tailscale
  const { data: c2 } = parseJsonc<any>(next);
  const dnsServers: any[] = Array.isArray(c2?.dns?.servers) ? c2.dns.servers : [];
  if (!dnsServers.some((s) => s?.type === 'tailscale')) {
    next = patchJsonc(next, ['dns', 'servers', dnsServers.length], {
      type: 'tailscale', tag: 'ts-dns', endpoint: tag,
      accept_default_resolvers: false, accept_search_domain: false
    });
  }
  const domain = opts.tailnetDomain.trim();
  const { data: c3 } = parseJsonc<any>(next);
  const dnsRules: any[] = Array.isArray(c3?.dns?.rules) ? c3.dns.rules : [];
  if (domain && !dnsRules.some((r) => r?.server === 'ts-dns')) {
    const newRules = [{ domain_suffix: [domain, 'ts.net'], server: 'ts-dns' }, ...dnsRules];
    next = patchJsonc(next, ['dns', 'rules'], newRules);
  }
  const routeRules: any[] = Array.isArray(c3?.route?.rules) ? c3.route.rules : [];
  if (!routeRules.some((r) => r?.outbound === tag)) {
    const insertAt = routeRules.findIndex((r) => r?.clash_mode === 'Direct');
    const tsRules: any[] = [
      ...(domain ? [{ domain_suffix: [domain], outbound: tag }] : []),
      { ip_cidr: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'], outbound: tag }
    ];
    const nextRR = [...routeRules];
    nextRR.splice(insertAt >= 0 ? insertAt : 1, 0, ...tsRules);
    next = patchJsonc(next, ['route', 'rules'], nextRR);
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
