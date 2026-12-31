import { exportNodeToShareUri as baseUri } from './nodeOps';
import { base64ToUtf8 } from '../adapters/ksuShell';
import { utf8ToBase64 } from './validators';

type Node = Record<string, any>;

// Extend the existing URI writer without changing the legacy UI entry point.
export function exportNodeToShareUri(ob: Node): string | null {
  const base = baseUri(ob);
  if (!base) return null;
  const tls = ob.tls || {}, tr = ob.transport || {};
  if (tr.type && !['ws', 'http', 'httpupgrade', 'grpc', 'quic'].includes(tr.type)) return null;
  const host = tr.headers?.Host || tr.headers?.host || tr.host;
  const hosts = Array.isArray(host) ? host.join(',') : host;
  const alpn = Array.isArray(tls.alpn) ? tls.alpn.join(',') : tls.alpn;
  if (ob.type === 'vmess') {
    const m = JSON.parse(base64ToUtf8(base.slice(8)));
    Object.assign(m, {
      host: hosts || '', alpn, allowInsecure: tls.insecure, packetEncoding: ob.packet_encoding,
      serviceName: tr.service_name, ed: tr.max_early_data, eh: tr.early_data_header_name
    });
    return 'vmess://' + utf8ToBase64(JSON.stringify(m));
  }
  // Preserve the original SS authority: standard Base64 may include slashes.
  const [address, hash] = base.split('#');
  const [prefix, query] = address.split('?');
  const params = new URLSearchParams(query);
  const set = (name: string, value: unknown) => {
    if (value !== undefined && value !== null) params.set(name, String(value));
  };
  if (ob.type === 'shadowsocks' && ob.plugin) {
    set('plugin', [ob.plugin, ob.plugin_opts].filter(Boolean).join(';'));
  }
  if (ob.type === 'vless') set('packetEncoding', ob.packet_encoding);
  if (ob.type === 'hysteria2') {
    set('upmbps', ob.up_mbps);
    set('downmbps', ob.down_mbps);
  }
  if (tls.reality?.enabled) {
    set('security', 'reality');
    set('pbk', tls.reality.public_key);
    set('sid', tls.reality.short_id);
  }
  if (tls.insecure) set('insecure', '1');
  set('alpn', alpn);
  if (tr.type) set('type', tr.type);
  set('host', hosts);
  set('ed', tr.max_early_data);
  set('eh', tr.early_data_header_name);
  return prefix + (params.size ? '?' + params.toString() : '') + '#' + hash;
}

export function exportNodesToSubscription(nodes: Node[], asBase64 = false) {
  const links = nodes.map(exportNodeToShareUri).filter((s): s is string => !!s);
  const text = links.join('\n');
  return { text: asBase64 ? utf8ToBase64(text) : text, count: links.length, skipped: nodes.length - links.length };
}
