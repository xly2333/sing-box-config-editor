import { isRecord, toStringArray } from '../core/analyzerHelpers';
import { outboundReferences } from '../core/analyzerRefs';
import { propagateOutboundTagRename } from '../core/inlineNodeOps';
import { insertJsoncArrayItem, parseJsonc, patchJsonc } from '../core/jsonc';
import { outboundTags, tagAllocator } from '../core/outboundTypes';
import { upsertTailscaleInConfig } from '../core/tailscaleOps';
import { fieldText } from './featuresInputs';

const list = (v: unknown): any[] => Array.isArray(v) ? v : [];

function dnsFor(cfg: any, tag: string) {
  const servers = list(cfg?.dns?.servers);
  return servers.find(s => s?.type === 'tailscale' && s.endpoint === tag)
    ?? servers.find(s => s?.type === 'tailscale' && !s.endpoint);
}

export function tailscaleFields(cfg: any) {
  const index = list(cfg?.endpoints).findIndex(e => e?.type === 'tailscale');
  const ep = index < 0 ? null : cfg.endpoints[index];
  const tag = ep ? fieldText(ep.tag) : 'ts-ep';
  const server = dnsFor(cfg, tag)?.tag;
  const domains = new Set<string>();
  if (ep) {
    for (const rule of list(cfg?.dns?.rules)) {
      if (server && rule?.server === server && !rule.invert) {
        toStringArray(rule.domain_suffix).forEach(s => domains.add(s));
      }
    }
    for (const rule of list(cfg?.route?.rules)) {
      if (tag && rule?.outbound === tag && !rule.invert) {
        toStringArray(rule.domain_suffix).forEach(s => domains.add(s));
      }
    }
  }
  const fields = {
    tag,
    hostname: ep ? fieldText(ep.hostname) : 'android-singbox',
    state_directory: ep ? fieldText(ep.state_directory) : '/data/adb/box/sing-box/tailscale',
    taildrop_directory: ep ? fieldText(ep.taildrop_directory) : '/sdcard/Download/Taildrop',
    auth_key: typeof ep?.auth_key === 'string' ? ep.auth_key : '',
    accept_routes: ep?.accept_routes !== false,
    system_interface: ep?.system_interface === true
  };
  return { index, fields, domains: [...domains] };
}

type Fields = ReturnType<typeof tailscaleFields>['fields'];

function addDomains(raw: string, tag: string, domains: string[]) {
  const cfg = parseJsonc(raw).data;
  const servers = list(cfg.dns?.servers);
  const dns = dnsFor(cfg, tag);
  const name = dns?.tag || tagAllocator(new Set(servers.map(s => s?.tag)))('ts-dns');
  if (!dns) {
    raw = insertJsoncArrayItem(raw, ['dns', 'servers'], servers.length, {
      type: 'tailscale', tag: name, endpoint: tag, accept_default_resolvers: false, accept_search_domain: false
    });
  } else if (!dns.tag) {
    raw = patchJsonc(raw, ['dns', 'servers', servers.indexOf(dns), 'tag'], name);
  }

  // Never broaden a user's conditional or inverted rule. Add only missing suffixes.
  for (const section of ['dns', 'route']) {
    const key = section === 'dns' ? 'server' : 'outbound';
    const target = section === 'dns' ? name : tag;
    const rules = list(cfg[section]?.rules);
    const existing = new Set(rules.filter(r => r?.[key] === target && !r.invert)
      .flatMap(r => toStringArray(r.domain_suffix)));
    const wanted = new Set(domains);
    if (section === 'dns' && !existing.size) wanted.add('ts.net');
    const missing = [...wanted].filter(s => !existing.has(s));
    if (!missing.length) continue;
    const idx = rules.findIndex(r => r?.[key] === target && Array.isArray(r.domain_suffix)
      && Object.keys(r).every(k => k === key || k === 'domain_suffix'));
    if (idx < 0) {
      raw = insertJsoncArrayItem(raw, [section, 'rules'], 0, { domain_suffix: missing, [key]: target });
    } else {
      missing.forEach((suffix, i) => {
        raw = insertJsoncArrayItem(raw, [section, 'rules', idx, 'domain_suffix'], rules[idx].domain_suffix.length + i, suffix);
      });
    }
  }
  return raw;
}

export function applyTailscale(raw: string, fields: Fields, domains: string[]) {
  const cfg = parseJsonc(raw).data;
  const { index, fields: original } = tailscaleFields(cfg);
  const tag = fields.tag === original.tag ? fields.tag : fields.tag.trim();
  if (!isRecord(cfg) || !tag) throw new Error('请检查配置并填写端点 Tag');
  if (cfg.endpoints !== undefined && !Array.isArray(cfg.endpoints)) throw new Error('请先修正 endpoints 数组');
  if (index < 0 || domains.length) {
    if ([cfg.dns, cfg.route].some(v => v !== undefined && !isRecord(v)) ||
        [cfg.dns?.servers, cfg.dns?.rules, cfg.route?.rules].some(v => v !== undefined && !Array.isArray(v))) {
      throw new Error('请先修正 DNS 或路由结构');
    }
  }
  if ((index < 0 || tag !== original.tag) && outboundTags(cfg).has(tag)) throw new Error('端点 Tag 已被占用');

  let next = raw;
  if (index < 0) {
    next = upsertTailscaleInConfig(raw, {
      tag, hostname: fields.hostname, stateDirectory: fields.state_directory,
      taildropDirectory: fields.taildrop_directory, authKey: fields.auth_key,
      acceptRoutes: fields.accept_routes, systemInterface: fields.system_interface, tailnetDomain: ''
    });
  } else {
    for (const key of Object.keys(fields) as (keyof Fields)[]) {
      const v = fields[key];
      if (v === original[key]) continue;
      next = patchJsonc(next, ['endpoints', index, key], typeof v === 'string' ? v.trim() || undefined : v);
    }
    if (tag !== original.tag && original.tag) {
      const matches = [...list(cfg.endpoints), ...list(cfg.outbounds)].filter(e => e?.tag === original.tag);
      if (matches.length !== 1 || outboundReferences(cfg).some(ref => ref.tags.includes(original.tag)
        && Array.isArray(ref.owner[ref.key]) && ref.tags.length !== ref.owner[ref.key].length)) {
        throw new Error('原端点 Tag 重复或引用格式无效，无法安全重命名');
      }
      next = propagateOutboundTagRename(next, original.tag, tag);
    }
  }
  return domains.length ? addDomains(next, tag, domains) : next;
}
