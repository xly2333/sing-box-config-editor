import { extractResolverServer, isRecord } from './analyzerHelpers';

export type DnsRefPath = Array<string | number>;

type DnsReference = {
  tag: string;
  where: string;
  path: DnsRefPath;
  kind: 'final' | 'dns-rule' | 'resolve' | 'resolver';
  canMigrateRcode: boolean;
};

// Only dns.final and a top-level DNS route can be rewritten as predefined
// answers. In particular a resolve action needs an actual DNS server.
export function collectDnsReferences(cfg: Record<string, any>): DnsReference[] {
  const refs: DnsReference[] = [];
  function add(value: unknown, where: string, path: DnsRefPath, kind: DnsReference['kind'], canMigrateRcode = false) {
    if (typeof value === 'string' && value.trim()) refs.push({ tag: value, where, path, kind, canMigrateRcode });
  }
  add(cfg.dns?.final, 'dns.final', ['dns', 'final'], 'final', true);
  function rules(list: unknown, section: 'dns' | 'route', parent: string, parentPath: DnsRefPath) {
    if (!Array.isArray(list)) return;
    list.forEach((rule, i) => {
      if (!isRecord(rule)) return;
      const where = parent + '.rules[' + i + ']';
      const path: DnsRefPath = [...parentPath, 'rules', i];
      if (section === 'dns') {
        add(rule.server, where + '.server', [...path, 'server'], 'dns-rule', parent === 'dns' && (!rule.action || rule.action === 'route'));
      } else if (rule.action === 'resolve') {
        add(rule.server, where + '.server', [...path, 'server'], 'resolve');
      }
      if (rule.type === 'logical') rules(rule.rules, section, where, path);
    });
  }
  rules(cfg.dns?.rules, 'dns', 'dns', ['dns']);
  rules(cfg.route?.rules, 'route', 'route', ['route']);

  function resolvers(obj: unknown, where: string, path: DnsRefPath) {
    if (!isRecord(obj)) return;
    for (const key of ['domain_resolver', 'address_resolver', 'default_domain_resolver']) {
      const val = obj[key];
      const fieldPath: DnsRefPath = isRecord(val) ? [...path, key, 'server'] : [...path, key];
      add(extractResolverServer(val), where + '.' + key, fieldPath, 'resolver');
    }
  }
  for (const key of ['route', 'ntp', 'dns']) resolvers(cfg[key], key, [key]);
  const lists: Array<[string, DnsRefPath, unknown]> = [
    ['dns.servers', ['dns', 'servers'], cfg.dns?.servers],
    ['route.rule_set', ['route', 'rule_set'], cfg.route?.rule_set],
    ['outbounds', ['outbounds'], cfg.outbounds],
    ['endpoints', ['endpoints'], cfg.endpoints],
    ['inbounds', ['inbounds'], cfg.inbounds],
    ['http_clients', ['http_clients'], cfg.http_clients],
    ['services', ['services'], cfg.services],
    ['providers', ['providers'], cfg.providers],
    ['outbound_providers', ['outbound_providers'], cfg.outbound_providers]
  ];
  for (const [key, basePath, items] of lists) {
    if (Array.isArray(items)) items.forEach((v, i) => resolvers(v, key + '[' + i + ']', [...basePath, i]));
  }
  return refs;
}
