import { extractResolverServer, isRecord } from './analyzerHelpers';

type DnsReference = {
  tag: string;
  where: string;
  kind: 'final' | 'dns-rule' | 'resolve' | 'resolver';
  canMigrateRcode: boolean;
};

// Only dns.final and a top-level DNS route can be rewritten as predefined
// answers. In particular a resolve action needs an actual DNS server.
export function collectDnsReferences(cfg: Record<string, any>): DnsReference[] {
  const refs: DnsReference[] = [];
  function add(value: unknown, where: string, kind: DnsReference['kind'], canMigrateRcode = false) {
    if (typeof value === 'string' && value.trim()) refs.push({ tag: value, where, kind, canMigrateRcode });
  }
  add(cfg.dns?.final, 'dns.final', 'final', true);
  function rules(list: unknown, section: 'dns' | 'route', parent: string) {
    if (!Array.isArray(list)) return;
    list.forEach((rule, i) => {
      if (!isRecord(rule)) return;
      const path = parent + '.rules[' + i + ']';
      if (section === 'dns') {
        add(rule.server, path + '.server', 'dns-rule', parent === 'dns' && (!rule.action || rule.action === 'route'));
      } else if (rule.action === 'resolve') {
        add(rule.server, path + '.server', 'resolve');
      }
      if (rule.type === 'logical') rules(rule.rules, section, path);
    });
  }
  rules(cfg.dns?.rules, 'dns', 'dns');
  rules(cfg.route?.rules, 'route', 'route');

  function resolvers(obj: unknown, path: string) {
    if (!isRecord(obj)) return;
    for (const key of ['domain_resolver', 'address_resolver', 'default_domain_resolver']) {
      add(extractResolverServer(obj[key]), path + '.' + key, 'resolver');
    }
  }
  for (const key of ['route', 'ntp', 'dns']) resolvers(cfg[key], key);
  const lists = {
    'dns.servers': cfg.dns?.servers, 'route.rule_set': cfg.route?.rule_set,
    outbounds: cfg.outbounds, endpoints: cfg.endpoints, inbounds: cfg.inbounds,
    http_clients: cfg.http_clients, services: cfg.services,
    providers: cfg.providers, outbound_providers: cfg.outbound_providers
  };
  for (const [key, items] of Object.entries(lists)) {
    if (Array.isArray(items)) items.forEach((v, i) => resolvers(v, key + '[' + i + ']'));
  }
  return refs;
}
