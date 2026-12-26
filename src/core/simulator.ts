import {
  compileSingBoxRegex, toStringArray, isRecord, ipToBigInt4, parseIpv6Words, matchIpv4Cidr, matchIpv6CidrWords
} from './analyzerHelpers';
import type { TraceStep } from './types';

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
  return list.filter(x => typeof x === 'string' || typeof x === 'number').map((x) => {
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
    inbound?: string;
    localRules?: Record<string, any>;
  }
): { dnsTrace: TraceStep[]; routeTrace: TraceStep[] } {
  if (!isRecord(cfg)) return { dnsTrace: [], routeTrace: [] };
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
      const ports = (Array.isArray(rule.port) ? rule.port : [rule.port])
        .filter((p: unknown) => typeof p === 'string' || typeof p === 'number').map(Number);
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

  type Match = boolean | 'unknown' | 'invalid';
  function combine(values: Match[], or: boolean): Match {
    if (values.includes('invalid')) return 'invalid';
    if (values.includes(or)) return or;
    return values.includes('unknown') ? 'unknown' : !or;
  }
  const invert = (m: Match, neg: boolean) => neg && typeof m === 'boolean' ? !m : m;
  const known = new Set([
    'type', 'invert', 'clash_mode', 'query_type', 'ip_version', 'network', 'inbound',
    'domain', 'domain_suffix', 'domain_keyword', 'domain_regex', 'ip_cidr', 'ip_is_private',
    'port', 'port_range', 'rule_set', 'package_name', 'process_name', 'protocol',
    'action', 'outbound', 'server', 'method', 'no_drop', 'rcode', 'answer', 'ns', 'extra',
    'strategy', 'disable_cache', 'rewrite_ttl', 'client_subnet', 'timeout', 'sniffer',
    'udp_connect', 'udp_disable_domain_unmapping', 'override_address', 'override_port',
    'udp_timeout', 'tls_fragment', 'tls_record_fragment', 'network_strategy', 'fallback_delay'
  ]);
  const evaluate = (r: any, dns: boolean, headless = false, depth = 0): Match => {
    if (!isRecord(r) || depth > 64) return 'invalid';
    if (r.type === 'logical') {
      if (!['and', 'or'].includes(r.mode) || !Array.isArray(r.rules) || !r.rules.length) return 'invalid';
      const values = r.rules.map((sub: any) => evaluate(sub, dns, headless, depth + 1));
      return invert(combine(values, r.mode === 'or'), r.invert);
    }
    if ((r.type && r.type !== 'default') || r.rules !== undefined) return 'invalid';
    const tests: Match[] = [];
    if (Object.keys(r).some(k => !known.has(k)) || (dns && r.outbound)) tests.push('unknown');
    if (r.inbound) tests.push(input.inbound ? toStringArray(r.inbound).includes(input.inbound) : 'unknown');
    if (r.clash_mode) tests.push(toStringArray(r.clash_mode).some(m => m.toLowerCase() === input.clashMode.toLowerCase()));
    if (r.query_type !== undefined) tests.push(dns ? normalizeQueryTypes(r.query_type).includes(input.queryType) : 'unknown');
    if (r.ip_version !== undefined) {
      const version = dns ? (input.queryType === 'AAAA' ? 6 : 4) : ip4 !== null ? 4 : ip6 ? 6 : input.ipVersion;
      tests.push(r.ip_version === version);
    }
    if (r.network) tests.push(toStringArray(r.network).some(n => n.toLowerCase() === effNet));
    for (const key of ['package_name', 'process_name']) {
      if (r[key]) tests.push(toStringArray(r[key]).some(p => p.toLowerCase() === domain) ? true : 'unknown');
    }

    const addresses: Match[] = [];
    const hit = matchDomainGroup(r);
    if (hit !== null) addresses.push(hit);
    if (r.ip_cidr) {
      addresses.push(!isIpInput ? 'unknown' : toStringArray(r.ip_cidr).some(c =>
        ip4 !== null ? matchIpv4Cidr(ip4, c) : !!ip6 && matchIpv6CidrWords(ip6, c)));
    }
    if (r.ip_is_private) {
      const local4 = ip4 !== null && ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16'].some(c => matchIpv4Cidr(ip4, c));
      const local6 = !!ip6 && ['fc00::/7', 'fe80::/10', '::1/128'].some(c => matchIpv6CidrWords(ip6, c));
      addresses.push(isIpInput ? local4 || local6 : 'unknown');
    }
    if (addresses.length) tests.push(combine(addresses, true));
    if (r.rule_set) {
      if (headless) return 'invalid';
      const results = toStringArray(r.rule_set).map((name): Match => {
        const set = Object.hasOwn(localSets, name) ? localSets[name] : undefined;
        if (!isRecord(set) || !Array.isArray(set.rules)) return 'unknown';
        return combine(set.rules.map((sub: any) => evaluate(sub, dns, true, depth + 1)), true);
      });
      tests.push(results.length ? combine(results, true) : 'invalid');
    }
    if (r.port !== undefined || r.port_range !== undefined) tests.push(effPort ? matchPortCond(r) : 'unknown');
    if (r.protocol) {
      const proto = effPort === 53 ? 'dns' : effNet === 'udp' && effPort === 123 ? 'ntp' : '';
      tests.push(proto ? toStringArray(r.protocol).includes(proto) : 'unknown');
    }
    if (headless && tests.length === 0) return 'invalid';
    return invert(combine(tests, false), r.invert);
  };

  function summarize(r: any): string {
    if (!isRecord(r)) return '无效规则';
    if (r.type === 'logical') {
      return (r.invert ? '取反 ' : '') + r.mode.toUpperCase() + '(' + r.rules.map(summarize).join(', ') + ')';
    }
    const parts = Object.keys(r)
      .filter(k => !['type', 'action', 'server', 'method', 'rcode'].includes(k) && (k !== 'outbound' || Array.isArray(r[k])))
      .map(k => k + '=' + JSON.stringify(r[k]));
    return parts.join(' & ') || '无条件匹配';
  }

  function trace(dns: boolean): TraceStep[] {
    const section = dns ? cfg.dns : cfg.route;
    const rules = Array.isArray(section?.rules) ? section.rules : [];
    const steps: TraceStep[] = [];
    let terminal = dns && isIpInput;
    const label = dns ? 'server → ' : 'outbound → ';
    for (const [i, rule] of rules.entries()) {
      const state = evaluate(rule, dns);
      if (state === 'invalid') {
        steps.push({ index: i + 1, matched: false, summary: '无效规则或 logical 子规则结构错误', result: '已跳过' });
        continue;
      }
      const matched = !terminal && state === true;
      const target = dns ? rule.server : rule.outbound;
      const param = dns ? rule.rcode : rule.method;
      const action = typeof rule.action === 'string' ? rule.action : '';
      const result = typeof target === 'string' ? label + target : action
        ? (dns ? '' : 'action: ') + action + (typeof param === 'string' ? '(' + param + ')' : '')
        : label + '?';
      const summary = state === 'unknown' ? '无法确定（缺少上下文或规则集） ' + summarize(rule) : summarize(rule);
      steps.push({ index: i + 1, matched, summary, result });
      if (matched && action !== 'route-options' && (dns || !['sniff', 'resolve'].includes(action))) terminal = true;
    }
    if (!terminal) steps.push({
      index: rules.length + 1, matched: true, summary: (dns ? 'dns' : 'route') + '.final 兜底',
      result: label + (typeof section?.final === 'string' ? section.final : '默认')
    });
    return steps;
  }
  return { dnsTrace: trace(true), routeTrace: trace(false) };
}
