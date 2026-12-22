import { compileSingBoxRegex, toStringArray } from './analyzerHelpers';
import type { TraceStep } from './types';

function ipToBigInt4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let res = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    res = (res << 8) | n;
  }
  return res >>> 0;
}

function matchIpv4Cidr(ipNum: number, cidr: string): boolean {
  const parts = cidr.split('/');
  if (parts.length > 2) return false;
  const netNum = ipToBigInt4(parts[0]);
  if (netNum === null) return false;
  let bits = 32;
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[1])) return false;
    bits = Number(parts[1]);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  }
  if (bits === 0) return true;
  if (bits === 32) return ipNum === netNum;
  const mask = (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function parseIpv6Words(rawIp: string): number[] | null {
  const ip = rawIp.split('%')[0].trim();
  if (!ip.includes(':')) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length > 7) return null;
  const zeros = Array(8 - left.length - right.length).fill('0');
  const full = [...left, ...zeros, ...right];
  if (full.length !== 8) return null;
  const words: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

function matchIpv6CidrWords(ipWords: number[], cidr: string): boolean {
  const parts = cidr.split('/');
  if (parts.length > 2) return false;
  const netWords = parseIpv6Words(parts[0]);
  if (!netWords) return false;
  let bits = 128;
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[1])) return false;
    bits = Number(parts[1]);
    if (!Number.isInteger(bits) || bits < 0 || bits > 128) return false;
  }
  if (bits === 0) return true;
  const fullWords = Math.min(8, Math.floor(bits / 16));
  for (let i = 0; i < fullWords; i++) {
    if (ipWords[i] !== netWords[i]) return false;
  }
  const rem = bits % 16;
  if (rem > 0 && fullWords < 8) {
    const mask = (0xffff << (16 - rem)) & 0xffff;
    if ((ipWords[fullWords] & mask) !== (netWords[fullWords] & mask)) return false;
  }
  return true;
}

function parseSimTarget(raw: string): { host: string; port?: number } {
  const t = raw.trim();
  const br = /^\[([^\]]+)\](?::(\d+))?$/.exec(t);
  if (br) return { host: br[1].toLowerCase(), port: br[2] ? Number(br[2]) : undefined };
  const firstColon = t.indexOf(':');
  const lastColon = t.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    const p = Number(t.slice(lastColon + 1));
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      return { host: t.slice(0, lastColon).toLowerCase(), port: p };
    }
  }
  return { host: t.toLowerCase() };
}

function matchDomainSuffix(domain: string, suffix: string): boolean {
  const low = suffix.toLowerCase();
  if (!low) return false;
  if (low.startsWith('.')) return domain.endsWith(low);
  return domain === low || domain.endsWith('.' + low);
}

function normalizeQueryTypes(v: unknown): string[] {
  const list = Array.isArray(v) ? v : v !== undefined ? [v] : [];
  return list.map((x) => {
    const s = String(x).trim().toUpperCase();
    if (s === '1') return 'A';
    if (s === '28') return 'AAAA';
    if (s === '65') return 'HTTPS';
    if (s === '64') return 'SVCB';
    if (s === '12') return 'PTR';
    return s;
  }).filter(Boolean);
}

/**
 * Simulate DNS & Route rule matching for a given domain, IPv4, IPv6, port, network, or Android package input.
 */
export function simulateDomainMatch(
  cfg: Record<string, any>,
  input: {
    domain: string;
    clashMode: string;
    queryType: 'A' | 'AAAA';
    ipVersion: 4 | 6;
    network?: 'tcp' | 'udp';
    port?: number;
    localRules?: Record<string, any>;
  }
): { dnsTrace: TraceStep[]; routeTrace: TraceStep[] } {
  const parsedTarget = parseSimTarget(input.domain);
  const domain = parsedTarget.host;
  const effPort = input.port || parsedTarget.port;
  const effNet = (input.network || 'tcp').toLowerCase();
  const ip4 = ipToBigInt4(domain);
  const ip6 = ip4 === null ? parseIpv6Words(domain) : null;
  const isIpInput = ip4 !== null || ip6 !== null;
  const localSets = input.localRules || {};

  const matchPortCond = (rule: any): boolean => {
    let hasPortRule = false;
    let portMatched = false;
    if (rule.port !== undefined) {
      hasPortRule = true;
      const ports = (Array.isArray(rule.port) ? rule.port : [rule.port]).map(Number);
      if (effPort && ports.includes(effPort)) portMatched = true;
    }
    if (rule.port_range !== undefined) {
      hasPortRule = true;
      for (const rng of toStringArray(rule.port_range)) {
        const [a, b] = rng.split(':').map((x) => Number(x || 0));
        const lo = a || 1;
        const hi = b || 65535;
        if (effPort && effPort >= lo && effPort <= hi) portMatched = true;
      }
    }
    return !hasPortRule || portMatched;
  };

  const matchDomainGroup = (rule: any): boolean | null => {
    const domList = toStringArray(rule.domain);
    const sfxList = toStringArray(rule.domain_suffix);
    const kwList = toStringArray(rule.domain_keyword);
    const rxList = toStringArray(rule.domain_regex);
    if (!domList.length && !sfxList.length && !kwList.length && !rxList.length) return null;
    if (isIpInput) return false;
    return (
      domList.some((d) => d.toLowerCase() === domain) ||
      sfxList.some((s) => matchDomainSuffix(domain, s)) ||
      kwList.some((k) => domain.includes(k.toLowerCase())) ||
      rxList.some((p) => compileSingBoxRegex(p).regex?.test(domain))
    );
  };

  const matchSingleHeadlessRule = (rule: any): boolean => {
    if (!rule || typeof rule !== 'object') return false;
    if (rule.type === 'logical' && Array.isArray(rule.rules)) {
      const res = rule.mode === 'or'
        ? rule.rules.some((sub: any) => matchSingleHeadlessRule(sub))
        : rule.rules.every((sub: any) => matchSingleHeadlessRule(sub));
      return rule.invert ? !res : res;
    }

    let hasAnyGroup = false;
    let ok = true;

    const domHit = matchDomainGroup(rule);
    if (domHit !== null) {
      hasAnyGroup = true;
      if (!domHit) ok = false;
    }

    const cidrs = toStringArray(rule.ip_cidr);
    if (cidrs.length) {
      hasAnyGroup = true;
      const ipHit =
        (ip4 !== null && cidrs.some((c) => !c.includes(':') && matchIpv4Cidr(ip4, c))) ||
        (ip6 !== null && cidrs.some((c) => c.includes(':') && matchIpv6CidrWords(ip6, c)));
      if (!ipHit) ok = false;
    }

    if (rule.port !== undefined || rule.port_range !== undefined) {
      hasAnyGroup = true;
      if (!matchPortCond(rule)) ok = false;
    }

    const pkgs = toStringArray(rule.package_name);
    if (pkgs.length) {
      hasAnyGroup = true;
      if (!pkgs.some((p) => p.toLowerCase() === domain)) ok = false;
    }

    const procs = toStringArray(rule.process_name);
    if (procs.length) {
      hasAnyGroup = true;
      if (!procs.some((p) => p.toLowerCase() === domain)) ok = false;
    }

    if (!hasAnyGroup) return false;
    return rule.invert ? !ok : ok;
  };

  const matchInRuleSet = (rsName: string): boolean => {
    const data = localSets[rsName];
    if (!data || !Array.isArray(data.rules)) return false;
    return data.rules.some((rule: any) => matchSingleHeadlessRule(rule));
  };

  const evalCond = (r: any, isDns: boolean): boolean => {
    if (!r || typeof r !== 'object') return false;
    if (r.type === 'logical' && Array.isArray(r.rules)) {
      const res = r.mode === 'or'
        ? r.rules.some((sub: any) => evalCond(sub, isDns))
        : r.rules.every((sub: any) => evalCond(sub, isDns));
      return r.invert ? !res : res;
    }

    let ok = true;
    if (r.clash_mode && !toStringArray(r.clash_mode).some((m) => m.toLowerCase() === input.clashMode.toLowerCase())) ok = false;
    if (isDns && r.query_type !== undefined) {
      const qts = normalizeQueryTypes(r.query_type);
      if (qts.length > 0 && !qts.includes(input.queryType.toUpperCase())) ok = false;
    }
    const effIpVer = ip4 !== null ? 4 : ip6 !== null ? 6 : input.ipVersion;
    if (!isDns && r.ip_version && Number(r.ip_version) !== effIpVer) ok = false;
    if (!isDns && r.network && !toStringArray(r.network).some((n) => n.toLowerCase() === effNet)) ok = false;
    if (r.package_name && !toStringArray(r.package_name).some((p) => p.toLowerCase() === domain)) ok = false;
    if (r.process_name && !toStringArray(r.process_name).some((p) => p.toLowerCase() === domain)) ok = false;

    const domHit = matchDomainGroup(r);
    if (domHit === false) ok = false;

    if (r.ip_cidr) {
      const cidrs = toStringArray(r.ip_cidr);
      const matched =
        (ip4 !== null && cidrs.some((c) => !c.includes(':') && matchIpv4Cidr(ip4, c))) ||
        (ip6 !== null && cidrs.some((c) => c.includes(':') && matchIpv6CidrWords(ip6, c)));
      if (!matched) ok = false;
    }
    if (r.ip_is_private) {
      const isPriv4 = ip4 !== null && ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16'].some((c) => matchIpv4Cidr(ip4, c));
      const isPriv6 = ip6 !== null && ['fc00::/7', 'fe80::/10', '::1/128'].some((c) => matchIpv6CidrWords(ip6, c));
      if (!isPriv4 && !isPriv6) ok = false;
    }
    if (r.rule_set) {
      const sets = toStringArray(r.rule_set);
      const matched = sets.some((rs) => {
        if (rs in localSets) return matchInRuleSet(rs);
        if (!isIpInput && (rs === 'cn' || rs === 'geosite-cn' || rs === 'cn-domain') && domain.endsWith('.cn')) return true;
        return false;
      });
      if (!matched) ok = false;
    }
    if (r.port !== undefined || r.port_range !== undefined) {
      if (!matchPortCond(r)) ok = false;
    }
    if (r.protocol) {
      const protos = toStringArray(r.protocol).map((p) => p.toLowerCase());
      const protoHit = (effPort === 53 && protos.includes('dns')) || (effNet === 'udp' && effPort === 123 && protos.includes('ntp'));
      if (!protoHit) ok = false;
    }
    if (r.network_type || r.wifi_ssid) {
      ok = false;
    }
    return r.invert ? !ok : ok;
  };

  const summarize = (r: any): string => {
    const parts: string[] = [];
    if (r.type === 'logical') parts.push(`${r.mode?.toUpperCase()}(${(r.rules || []).map(summarize).join(', ')})`);
    if (r.clash_mode) parts.push(`mode=${toStringArray(r.clash_mode).join('|')}`);
    if (r.network) parts.push(`net=${toStringArray(r.network).join('|')}`);
    if (r.query_type !== undefined) parts.push(`qtype=${normalizeQueryTypes(r.query_type).join('|')}`);
    if (r.ip_version) parts.push(`ipv${r.ip_version}`);
    if (r.port !== undefined) parts.push(`port=${Array.isArray(r.port) ? r.port.join(',') : r.port}`);
    if (r.package_name) parts.push(`pkg[${toStringArray(r.package_name).slice(0, 2).join(',')}…]`);
    if (r.domain_suffix) parts.push(`suffix[${toStringArray(r.domain_suffix).slice(0, 2).join(',')}${toStringArray(r.domain_suffix).length > 2 ? '…' : ''}]`);
    if (r.domain_regex) parts.push(`regex[${toStringArray(r.domain_regex)[0]}]`);
    if (r.rule_set) parts.push(`rule_set=${toStringArray(r.rule_set).join(',')}`);
    if (r.protocol) parts.push(`proto=${toStringArray(r.protocol).join(',')}`);
    if (r.ip_cidr) parts.push(`cidr=${toStringArray(r.ip_cidr).join(',')}`);
    if (r.ip_is_private) parts.push('ip_is_private');
    if (r.invert) parts.push('(取反)');
    if (parts.length === 0) parts.push('无条件匹配');
    return parts.join(' & ');
  };

  const dnsTrace: TraceStep[] = [];
  const dnsRules = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  let dnsHit = false;
  for (let i = 0; i < dnsRules.length; i++) {
    const r = dnsRules[i];
    const matched = !dnsHit && !isIpInput && evalCond(r, true);
    const result = r.server
      ? `server → ${r.server}`
      : r.action
        ? `${r.action}${r.rcode ? `(${r.rcode})` : ''}`
        : 'server → ?';
    dnsTrace.push({ index: i + 1, matched, summary: summarize(r), result });
    if (matched) dnsHit = true;
  }
  if (!dnsHit && !isIpInput) {
    dnsTrace.push({ index: dnsRules.length + 1, matched: true, summary: 'dns.final 兜底', result: `server → ${cfg.dns?.final || '默认'}` });
  }

  const routeTrace: TraceStep[] = [];
  const routeRules = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  let routeHit = false;
  for (let i = 0; i < routeRules.length; i++) {
    const r = routeRules[i];
    const isNonTerminal = r.action === 'sniff' || r.action === 'route-options' || r.action === 'resolve';
    const matched = !routeHit && evalCond(r, false);
    const result = r.outbound
      ? `outbound → ${r.outbound}`
      : r.action
        ? `action: ${r.action}${r.method ? `(${r.method})` : ''}`
        : 'outbound → ?';
    routeTrace.push({ index: i + 1, matched, summary: summarize(r), result });
    if (matched && !isNonTerminal) routeHit = true;
  }
  if (!routeHit) {
    routeTrace.push({ index: routeRules.length + 1, matched: true, summary: 'route.final 兜底', result: `outbound → ${cfg.route?.final || '默认'}` });
  }

  return { dnsTrace, routeTrace };
}
