import { cidrWithin, isRecord, toStringArray } from './analyzerHelpers';

const magicIp = '100.100.100.100';
const magicPort = 53;

// Only inspect parsed DNS and route settings. Comments, subscription URLs
// and unrelated outbound fields are not evidence of a Tailscale network.
function hasSignal(value: unknown): boolean {
  if (typeof value === 'string') {
    return /^(?:tailscale|100\.64\.0\.0\/10|fd7a:115c:a1e0::(?:\/48|53(?:\/128)?))$|(?:^|\.)ts\.net\.?$|(?:^|:\/\/)100\.100\.100\.100(?:$|[/:])/i.test(value);
  }
  return Array.isArray(value) ? value.some(hasSignal) : isRecord(value) && Object.values(value).some(hasSignal);
}

function coversPort(rule: Record<string, any>) {
  if (rule.port === undefined && rule.port_range === undefined) return true;
  const ports = Array.isArray(rule.port) ? rule.port : [rule.port];
  return ports.includes(magicPort) || toStringArray(rule.port_range).some(range => {
    const match = /^(\d*):(\d*)$/.exec(range);
    return match && Number(match[1] || 0) <= magicPort && Number(match[2] || 65535) >= magicPort;
  });
}

function coversMagicDns(rule: any, direct: Set<string>, hijack: Record<string, any>) {
  if (!isRecord(rule) || !direct.has(rule.outbound) || rule.invert ||
    (rule.action && rule.action !== 'route') || (rule.type && rule.type !== 'default') ||
    (rule.ip_version && rule.ip_version !== 4) || !coversPort(rule)) return false;
  if (rule.ip_cidr !== undefined && !toStringArray(rule.ip_cidr).some(net => cidrWithin(magicIp, net))) return false;
  if (rule.protocol !== undefined && !toStringArray(rule.protocol).includes('dns')) return false;
  // A scoped route (e.g. Direct mode only) cannot exempt a broader hijack.
  // Accept shared selectors only when they cover every value on that hijack.
  for (const key of Object.keys(rule)) {
    if (['action', 'type', 'outbound', 'port', 'port_range', 'ip_cidr', 'ip_version', 'protocol', 'invert'].includes(key)) continue;
    const scope = toStringArray(hijack[key]), allowed = toStringArray(rule[key]);
    if (!scope.length || !scope.every(value => allowed.includes(value))) return false;
  }
  return true;
}

export function magicDnsPlan(cfg: Record<string, any>) {
  const rules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const index = rules.findIndex(r => r?.action === 'hijack-dns' || r?.outbound === 'dns-out');
  if (index < 0) return;
  const outbounds: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const endpoints: any[] = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const targets = [...outbounds, ...endpoints];
  if (!targets.some(t => t?.type === 'tailscale') && !hasSignal(cfg.route) && !hasSignal(cfg.dns)) return;
  const tags = new Set<string>(), duplicates = new Set<string>();
  for (const item of targets) {
    if (tags.has(item?.tag)) duplicates.add(item.tag);
    if (typeof item?.tag === 'string' && item.tag.trim()) tags.add(item.tag);
  }
  const direct = new Set<string>(outbounds.filter(o => o?.type === 'direct' && tags.has(o.tag) && !duplicates.has(o.tag))
    .map(o => o.tag));
  if (rules.slice(0, index).some(r => coversMagicDns(r, direct, rules[index]))) return;
  const outbound = direct.values().next().value;
  return { index, rule: outbound ? { ip_cidr: [magicIp + '/32'], port: [magicPort], outbound } : undefined };
}
