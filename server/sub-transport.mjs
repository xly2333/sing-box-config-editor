export function parsePort(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return 0;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : 0;
}

export function list(value) {
  return String(value || '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(s => s.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

export function setAlpn(tls, value) {
  const protocols = list(value);
  if (protocols.length) tls.alpn = protocols;
  return tls;
}

export function setTransport(ob, type, opts = {}) {
  const net = String(type || '').toLowerCase();
  const path = String(opts.path || '/');
  const host = opts.host || opts.wsHost;
  if (net === 'xhttp' || net === 'splithttp') {
    throw new RangeError('不支持 XHTTP/SplitHTTP，已保留原快照');
  }
  if (net === 'ws' || net === 'httpupgrade') {
    const tr = { type: net, path };
    if (host) tr.headers = { Host: String(host) };
    if (net === 'ws') {
      const i = path.indexOf('?');
      let ed;
      if (i >= 0) {
        const params = path.slice(i + 1).split('&').filter(p => {
          if (!/^ed=\d+$/.test(p)) return true;
          ed = p.slice(3);
          return false;
        });
        tr.path = (path.slice(0, i) || '/') + (params.length ? '?' + params.join('&') : '');
      }
      const max = Number(opts.maxEarlyData || opts.ed || ed);
      if (Number.isSafeInteger(max) && max > 0) {
        tr.max_early_data = max;
        tr.early_data_header_name = opts.earlyDataHeaderName || 'Sec-WebSocket-Protocol';
      }
    }
    ob.transport = tr;
  } else if (net === 'grpc') {
    ob.transport = { type: 'grpc', service_name: opts.serviceName || opts.service_name || path.replace(/^\//, '') };
  } else if (net === 'http' || net === 'h2') {
    ob.transport = { type: 'http', path };
    if (host) ob.transport.host = list(host);
  } else if (net === 'quic') ob.transport = { type: 'quic' };
}
