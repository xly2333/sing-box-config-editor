import { parseJsonc } from './jsonc';
import { DEFAULT_EXCLUDE } from './presetsModernize';
import {
  PROXY_OUTBOUND_TYPES,
  decodeBase64Utf8,
  dedupOutbounds,
  parseAnyShareLink
} from './subShareUri';
import {
  isXrayConfigObject,
  parseClashProxyProviders,
  parseClashYamlProxies,
  parseXrayOutbounds
} from './subClashXray';

export { PROXY_OUTBOUND_TYPES, decodeBase64Utf8, dedupOutbounds, parseAnyShareLink } from './subShareUri';
export { isXrayConfigObject, parseClashProxyProviders, parseClashYamlProxies, parseXrayOutbounds } from './subClashXray';
export { exportNodeToShareUri as exportShareUri, exportNodesToSubscription as exportShareSubscription } from './subShareUri';
export { extractZipWorkspace } from './zipWorkspace';

function stripLeadingComments(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').trimStart();
  let changed = true;
  while (changed) {
    changed = false;
    if (s.startsWith('#') || s.startsWith('//')) {
      const nl = s.indexOf('\n');
      s = nl === -1 ? '' : s.slice(nl + 1).trimStart();
      changed = true;
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/', 2);
      s = end === -1 ? '' : s.slice(end + 2).trimStart();
      changed = true;
    }
  }
  return s;
}

const clashHeader = /^\s*["']?proxies["']?\s*:/m;

export function convertAnyInputToNodes(raw: string): {
  format: string; outbounds: Record<string, any>[]; failed: number; error?: string;
} {
  try { return convertNodes(raw); }
  catch (e: any) {
    return { format: 'unsupported', outbounds: [], failed: 1, error: e.message || '节点转换失败' };
  }
}

function convertNodes(raw: string) {
  const tr = raw.trim();
  if (!tr) return { format: 'empty', outbounds: [], failed: 0 };

  const body = stripLeadingComments(tr);

  if (body.startsWith('{') || body.startsWith('[')) {
    const parsed = parseJsonc<any>(body);
    if (parsed.data) {
      const servers = Array.isArray(parsed.data) ? parsed.data : parsed.data.servers;
      if (Array.isArray(servers) && servers.some((x: any) => !x?.type && x?.server && x?.method && x.password !== undefined)) {
        const sipNodes = servers
          .filter((x: any) => x?.server && Number.isInteger(Number(x.server_port)) && Number(x.server_port) > 0 &&
            Number(x.server_port) <= 65535 && x.method && typeof x.password === 'string')
          .map((x: any) => {
            const ob: Record<string, any> = {
              type: 'shadowsocks',
              tag: String(x.remarks || `ss-${x.server}`),
              server: String(x.server),
              server_port: Number(x.server_port),
              method: String(x.method),
              password: String(x.password || '')
            };
            if (x.plugin) {
              ob.plugin = x.plugin === 'simple-obfs' ? 'obfs-local' : String(x.plugin);
              if (x.plugin_opts) ob.plugin_opts = String(x.plugin_opts);
            }
            return ob;
          });
        if (sipNodes.length > 0) return { format: 'sip008-json', outbounds: dedupOutbounds(sipNodes), failed: 0 };
      }
      if (isXrayConfigObject(parsed.data)) {
        const xr = parseXrayOutbounds(parsed.data);
        return { format: 'xray-json', outbounds: xr, failed: xr.length ? 0 : 1 };
      }
      const list = Array.isArray(parsed.data)
        ? parsed.data
        : Array.isArray(parsed.data.outbounds)
          ? parsed.data.outbounds
          : [];
      const nodes = list.filter((o: any) => o && typeof o === 'object' && PROXY_OUTBOUND_TYPES.has(String(o.type || '').toLowerCase()));
      if (nodes.length > 0) return { format: Array.isArray(parsed.data) ? 'sing-box-array' : 'sing-box-json', outbounds: dedupOutbounds(nodes), failed: 0 };
    }
  }

  if (clashHeader.test(tr)) {
    const clashNodes = parseClashYamlProxies(tr);
    if (clashNodes.length > 0) return { format: 'clash-yaml', outbounds: clashNodes, failed: 0 };
  }

  const parseUriLines = (txt: string) => {
    const outbounds: Record<string, any>[] = [];
    let failed = 0;
    let error: string | undefined;
    for (const ln of txt.split(/\r?\n/)) {
      const s = ln.trim();
      if (!s || s.startsWith('#')) continue;
      const r = parseAnyShareLink(s);
      if (r.outbound) outbounds.push(r.outbound);
      else {
        failed++;
        if (r.error?.includes('不支持的传输')) error = r.error;
      }
    }
    return { outbounds: dedupOutbounds(outbounds), failed, error };
  };

  const direct = parseUriLines(tr);
  if (direct.outbounds.length > 0 || direct.error) return { format: 'share-links', ...direct };

  const dec = decodeBase64Utf8(tr);
  if (dec) {
    if (clashHeader.test(dec)) {
      const cy = parseClashYamlProxies(dec);
      if (cy.length > 0) return { format: 'base64-clash-yaml', outbounds: cy, failed: 0 };
    }
    const b64Res = parseUriLines(dec);
    if (b64Res.outbounds.length > 0 || b64Res.error) return { format: 'base64-links', ...b64Res };
  }

  return { format: 'unknown', outbounds: direct.outbounds, failed: direct.failed };
}

export function buildSingBoxTemplateWithNodes(nodes: Record<string, any>[], sourceLabel: string): string {
  nodes = dedupOutbounds(nodes, ['📦 sing-box', '🟢 自动-测速', '🇨🇳 国内流量', 'FINAL', 'direct']);
  sourceLabel = sourceLabel.replace(/[\r\n]+/g, ' ');
  const tags = nodes.map((n) => String(n.tag));
  const doc = {
    $schema: 'https://sing-box.sagernet.org/schema.json',
    log: { level: 'warn', timestamp: true },
    experimental: {
      cache_file: { enabled: true, path: 'cache.db', store_fakeip: true, store_dns: true },
      clash_api: { default_mode: 'Rule', external_controller: '127.0.0.1:9090', secret: '', external_ui: 'zashboard' }
    },
    dns: {
      strategy: 'prefer_ipv4',
      servers: [
        {
          type: 'hosts',
          tag: 'hosts_fix',
          predefined: {
            'dns.alidns.com': ['223.5.5.5', '223.6.6.6'],
            'cloudflare-dns.com': ['104.16.248.249', '104.16.249.249']
          }
        },
        { type: 'quic', tag: 'alidns-quic', server: 'dns.alidns.com', domain_resolver: { server: 'hosts_fix', strategy: 'prefer_ipv4' } },
        { type: 'https', tag: 'cf-doh', detour: '📦 sing-box', server: 'cloudflare-dns.com', path: '/dns-query', domain_resolver: { server: 'hosts_fix', strategy: 'prefer_ipv4' } },
        { type: 'fakeip', tag: 'fakeip', inet4_range: '198.18.0.0/15' }
      ],
      rules: [
        { query_type: ['SVCB', 'HTTPS', 'PTR'], action: 'reject' },
        { clash_mode: 'Direct', server: 'alidns-quic' },
        { domain_suffix: ['.cn', '.xn--fiqs8s'], server: 'alidns-quic' },
        { rule_set: ['cn'], server: 'alidns-quic' },
        { query_type: ['AAAA'], action: 'predefined', rcode: 'NOERROR' },
        { server: 'fakeip' }
      ],
      final: 'cf-doh',
      reverse_mapping: true,
      optimistic: { enabled: true, timeout: '1h0m0s' }
    },
    inbounds: [
      {
        type: 'tun',
        tag: 'tun-in',
        mtu: 1400,
        address: ['10.8.0.1/24'],
        route_exclude_address: ['192.168.0.0/16', '172.16.0.0/12', '100.64.0.0/10', 'fd7a:115c:a1e0::/48'],
        auto_route: true,
        strict_route: false
      },
      { type: 'mixed', tag: 'mixed_in', listen: '127.0.0.1', listen_port: 7080 }
    ],
    outbounds: [
      { type: 'selector', tag: '📦 sing-box', outbounds: ['🟢 自动-测速', ...tags], interrupt_exist_connections: true },
      { type: 'urltest', tag: '🟢 自动-测速', outbounds: tags, url: 'https://www.gstatic.com/generate_204', interval: '10m', tolerance: 50 },
      { type: 'selector', tag: '🇨🇳 国内流量', outbounds: ['direct', '📦 sing-box'], default: 'direct' },
      { type: 'selector', tag: 'FINAL', outbounds: ['📦 sing-box', 'direct'], default: '📦 sing-box' },
      { type: 'direct', tag: 'direct', domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' } },
      ...nodes
    ],
    route: {
      rules: [
        { action: 'sniff', timeout: '300ms' },
        { protocol: 'dns', action: 'hijack-dns' },
        { clash_mode: 'Direct', outbound: 'direct' },
        { clash_mode: 'Global', outbound: '📦 sing-box' },
        { domain_suffix: ['.cn', '.xn--fiqs8s'], outbound: '🇨🇳 国内流量' },
        { rule_set: ['private', 'cn', 'cnip'], outbound: '🇨🇳 国内流量' },
        { ip_cidr: ['198.18.0.0/15'], outbound: 'FINAL' },
        { ip_is_private: true, outbound: '🇨🇳 国内流量' }
      ],
      rule_set: [
        { type: 'remote', tag: 'private', url: 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/private.srs' },
        { type: 'remote', tag: 'cn', url: 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/cn.srs' },
        { type: 'remote', tag: 'cnip', url: 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/cnip.srs' }
      ],
      final: 'FINAL',
      auto_detect_interface: true,
      default_domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' }
    }
  };
  return `// 由 ${sourceLabel} 自动转换生成（共 ${nodes.length} 个节点，可在「特性」页切换 Windows TUN / Android eBPF / TPROXY 入站）\n` + JSON.stringify(doc, null, 2) + '\n';
}

export function convertExternalConfigToSingBox(rawText: string, fileName = ''): {
  kind: 'sing-box' | 'converted' | 'invalid';
  format: string;
  nodeCount: number;
  content: string;
  error?: string;
} {
  const trimmed = rawText.trim();
  if (!trimmed) return { kind: 'invalid', format: 'empty', nodeCount: 0, content: '', error: '文件内容为空' };

  const nonComment = stripLeadingComments(trimmed);
  if (nonComment.startsWith('{')) {
    const parsed = parseJsonc<any>(trimmed);
    if (parsed.data && !isXrayConfigObject(parsed.data)) {
      const d = parsed.data;
      const isFullSingBox = Boolean(d.inbounds || d.route || d.dns || d.providers || d.outbound_providers || d.endpoints || d.services ||
        (Array.isArray(d.outbounds) && (Object.keys(d).some(k => k !== 'outbounds') ||
          d.outbounds.some((o: any) => !PROXY_OUTBOUND_TYPES.has(String(o?.type || '').toLowerCase())))));
      if (isFullSingBox) {
        return { kind: 'sing-box', format: 'sing-box-jsonc', nodeCount: Array.isArray(d.outbounds) ? d.outbounds.length : 0, content: rawText };
      }
    }
  }

  const conv = convertAnyInputToNodes(trimmed);
  if (conv.error || (conv.format === 'xray-json' && !conv.outbounds.length)) {
    return { kind: 'invalid', format: conv.format, nodeCount: 0, content: '', error: conv.error || '没有可转换的 Xray 节点' };
  }
  const providerYaml = conv.format === 'base64-clash-yaml' ? decodeBase64Utf8(trimmed) || '' : trimmed;
  const hasClashSettings = /^\s*["']?(?:proxy-providers|proxy-groups|mixed-port|tproxy-port|redir-port)["']?\s*:/m.test(providerYaml);
  const providers = hasClashSettings ? parseClashProxyProviders(providerYaml).filter(p => /^https?:\/\//i.test(p.url)) : [];
  if (conv.outbounds.length > 0 && !providers.length) {
    const label = fileName ? `${fileName} (${conv.format})` : conv.format;
    return {
      kind: 'converted',
      format: conv.format,
      nodeCount: conv.outbounds.length,
      content: buildSingBoxTemplateWithNodes(conv.outbounds, label)
    };
  }

  if (hasClashSettings) {
    const validRemote = dedupOutbounds(providers.map(p => ({ ...p, tag: p.tag.replace(/[\\/\0\r\n]/g, '_') })));
    const label = (fileName || 'Clash/Mihomo YAML').replace(/[\r\n]/g, ' ');
    const baseTxt = buildSingBoxTemplateWithNodes(conv.outbounds, label);
    const parsedBase = parseJsonc<any>(baseTxt).data;
    if (parsedBase) {
      if (validRemote.length > 0) {
        parsedBase.http_clients = [
          { tag: 'default', version: 2, detour: 'direct' },
          { tag: 'provider-dl', version: 2, detour: 'direct' }
        ];
        parsedBase.providers = validRemote.map((p) => ({
          type: 'remote',
          tag: p.tag,
          url: p.url,
          path: `./source/${p.tag}.json`,
          http_client: 'provider-dl',
          update_interval: p.interval || '12h'
        }));
        const [selector, auto] = parsedBase.outbounds;
        selector.use_all_providers = true;
        auto.use_all_providers = true;
        auto.exclude = DEFAULT_EXCLUDE;
        if (!conv.outbounds.length) {
          selector.outbounds.push('direct');
          delete auto.outbounds;
        }
        return {
          kind: 'converted',
          format: 'clash-provider-yaml',
          nodeCount: conv.outbounds.length || validRemote.length,
          content: `// 由 ${label} 自动转换生成（提取 ${validRemote.length} 个远程订阅源 providers）\n` + JSON.stringify(parsedBase, null, 2) + '\n'
        };
      }
      parsedBase.outbounds = [
        { type: 'selector', tag: '📦 sing-box', outbounds: ['direct'], interrupt_exist_connections: true },
        { type: 'selector', tag: '🇨🇳 国内流量', outbounds: ['direct', '📦 sing-box'], default: 'direct' },
        { type: 'selector', tag: 'FINAL', outbounds: ['📦 sing-box', 'direct'], default: '📦 sing-box' },
        { type: 'direct', tag: 'direct', domain_resolver: { server: 'alidns-quic', strategy: 'prefer_ipv4' } }
      ];
      return {
        kind: 'converted',
        format: 'clash-template-yaml',
        nodeCount: 0,
        content: `// 由 ${label} 模板转换生成（原文件未内嵌节点，可在「节点/订阅」页粘贴分享链接或添加订阅）\n` + JSON.stringify(parsedBase, null, 2) + '\n'
      };
    }
  }

  if (fileName.toLowerCase().endsWith('.json') || fileName.toLowerCase().endsWith('.jsonc') || nonComment.startsWith('{')) {
    return { kind: 'sing-box', format: 'jsonc-draft', nodeCount: 0, content: rawText };
  }

  return {
    kind: 'invalid',
    format: 'unknown',
    nodeCount: 0,
    content: '',
    error: '未能识别该配置格式（支持 sing-box JSONC / Clash·Mihomo YAML / Xray JSON / Base64 / 分享链接 / box.zip）'
  };
}
