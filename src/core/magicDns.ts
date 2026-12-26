import { cidrWithin, isRecord, toStringArray } from './analyzerHelpers';
import { evaluateRule } from './ruleLogic';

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

const targetFields = new Set(['action', 'type', 'outbound', 'port', 'port_range', 'ip_cidr', 'ip_version', 'protocol', 'invert']);

function canHijack(rule: Record<string, any>) {
  return evaluateRule(rule, item => {
    if (!coversPort(item) || (item.ip_version && item.ip_version !== 4)) return false;
    if (item.ip_cidr !== undefined && !toStringArray(item.ip_cidr).some(net => cidrWithin(magicIp, net))) return false;
    if (item.protocol !== undefined && !toStringArray(item.protocol).includes('dns')) return false;
    // Inbound, network and process selectors may match only part of the traffic.
    return Object.keys(item).every(key => targetFields.has(key)) ? true : undefined;
  }) !== false;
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
    if (targetFields.has(key)) continue;
    if (hijack.invert) return false;
    const scope = toStringArray(hijack[key]), allowed = toStringArray(rule[key]);
    if (!scope.length || !scope.every(value => allowed.includes(value))) return false;
  }
  return true;
}

export function magicDnsPlan(cfg: Record<string, any>) {
  const rules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  if (!rules.length) return;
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
  const legacy = new Set(outbounds.filter(o => o?.type === 'dns' && typeof o.tag === 'string').map(o => o.tag));
  if (!tags.has('dns-out')) legacy.add('dns-out');
  const bypass: any[] = [];
  for (const [index, rule] of rules.entries()) {
    if (!isRecord(rule)) continue;
    const hijack = rule.action === 'hijack-dns' || ((!rule.action || rule.action === 'route') && legacy.has(rule.outbound));
    if (hijack && canHijack(rule)) {
      const inbounds = toStringArray(rule.inbound);
      const covered = (scope: Record<string, any>) => bypass.some(r => coversMagicDns(r, direct, scope));
      if (inbounds.length ? inbounds.every(inbound => covered({ ...rule, inbound })) : covered(rule)) continue;
      const outbound = direct.values().next().value;
      return { index, rule: outbound ? { ip_cidr: [magicIp + '/32'], port: [magicPort], outbound } : undefined };
    }
    if (direct.has(rule.outbound)) bypass.push(rule);
  }
}
