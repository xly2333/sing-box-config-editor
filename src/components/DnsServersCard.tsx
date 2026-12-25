import { Plus } from 'lucide-react';
import React, { useState } from 'react';
import { insertJsoncArrayItem, parseJsonc, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
import { DNS_STRATEGIES, type ConfigAnalysis } from '../core/types';
import { useDialog } from './DialogProvider';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

const DNS_TYPES = ['quic', 'https', 'h3', 'tls', 'udp', 'tcp', 'local', 'dhcp', 'fakeip', 'tailscale', 'hosts'];

export const DnsServersCard: React.FC<Props> = ({ rawConfig, analysis, onUpdateConfig, onNotify }) => {
  const { prompt } = useDialog();
  const cfg = analysis.parsed || {};
  const dns = cfg.dns || {};
  const servers: any[] = Array.isArray(dns.servers) ? dns.servers : [];
  const fakeIdx = servers.findIndex((s) => s?.type === 'fakeip');
  const fakeSrv = fakeIdx !== -1 ? servers[fakeIdx] : null;

  const [newTag, setNewTag] = useState('');
  const [newType, setNewType] = useState('https');
  const [newHost, setNewHost] = useState('');
  const [newDetour, setNewDetour] = useState('');
  const [expanded, setExpanded] = useState(false);

  const setDnsField = (subPath: (string | number)[], val: unknown) => {
    onUpdateConfig(patchJsonc(rawConfig, ['dns', ...subPath], val));
  };

  const handleRenameDnsServer = (idx: number, oldTag: string, nextTagRaw: string) => {
    const nextTag = nextTagRaw.trim();
    if (!nextTag || nextTag === oldTag) return;
    if (servers.some((s, i) => i !== idx && s?.tag === nextTag)) {
      onNotify('DNS 服务器 tag 不能与已有项重名', false);
      return;
    }
    let next = patchJsonc(rawConfig, ['dns', 'servers', idx, 'tag'], nextTag);
    const { data: c2 } = parseJsonc<any>(next);
    if (c2?.dns?.final === oldTag) next = patchJsonc(next, ['dns', 'final'], nextTag);
    (Array.isArray(c2?.dns?.rules) ? c2.dns.rules : []).forEach((r: any, ri: number) => {
      if (r?.server === oldTag) next = patchJsonc(next, ['dns', 'rules', ri, 'server'], nextTag);
    });
    (Array.isArray(c2?.dns?.servers) ? c2.dns.servers : []).forEach((s: any, si: number) => {
      if (s?.domain_resolver === oldTag) next = patchJsonc(next, ['dns', 'servers', si, 'domain_resolver'], nextTag);
      else if (s?.domain_resolver?.server === oldTag) next = patchJsonc(next, ['dns', 'servers', si, 'domain_resolver', 'server'], nextTag);
      if (s?.address_resolver === oldTag) next = patchJsonc(next, ['dns', 'servers', si, 'address_resolver'], nextTag);
    });
    if (c2?.route?.default_domain_resolver === oldTag) next = patchJsonc(next, ['route', 'default_domain_resolver'], nextTag);
    else if (c2?.route?.default_domain_resolver?.server === oldTag) next = patchJsonc(next, ['route', 'default_domain_resolver', 'server'], nextTag);
    for (const rootKey of ['outbounds', 'endpoints', 'http_clients'] as const) {
      (Array.isArray(c2?.[rootKey]) ? c2[rootKey] : []).forEach((o: any, oi: number) => {
        if (o?.domain_resolver === oldTag) next = patchJsonc(next, [rootKey, oi, 'domain_resolver'], nextTag);
        else if (o?.domain_resolver?.server === oldTag) next = patchJsonc(next, [rootKey, oi, 'domain_resolver', 'server'], nextTag);
      });
    }
    onUpdateConfig(next);
    onNotify(`已将 DNS 服务器重命名为「${nextTag}」并同步全部引用`);
  };

  const addServerObj = (srv: Record<string, any>) => {
    let tag = String(srv.tag || 'dns');
    let seq = 2;
    const existing = new Set(servers.map((s) => String(s?.tag || '')));
    while (existing.has(tag)) tag = `${srv.tag}_${seq++}`;
    const finalObj = { ...srv, tag };
    const next = Array.isArray(dns.servers)
      ? insertJsoncArrayItem(rawConfig, ['dns', 'servers'], servers.length, finalObj)
      : patchJsonc(rawConfig, ['dns', 'servers'], [finalObj]);
    onUpdateConfig(next);
    onNotify(`已添加 DNS 服务器「${tag}」`);
  };

  const handleAddCustom = () => {
    const clean = newTag.trim() || `${newType}-dns`;
    if (!['local', 'dhcp', 'fakeip'].includes(newType) && !newHost.trim()) {
      onNotify('请填写 DNS 服务器地址或域名', false);
      return;
    }
    const obj: Record<string, any> = { type: newType, tag: clean };
    if (newType === 'fakeip') {
      obj.inet4_range = '198.18.0.0/15';
    } else if (!['local', 'dhcp'].includes(newType)) {
      obj.server = newHost.trim();
      if (newType === 'https' || newType === 'h3') obj.path = '/dns-query';
    }
    if (newDetour) obj.detour = newDetour;
    addServerObj(obj);
    setNewTag('');
    setNewHost('');
  };

  const handleEnableFakeIp = () => {
    addServerObj({ type: 'fakeip', tag: 'fakeip', inet4_range: '198.18.0.0/15' });
  };

  const visibleServers = expanded ? servers.map((s, i) => ({ s, i })) : servers.map((s, i) => ({ s, i })).slice(0, 6);

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          DNS 服务器与 FakeIP
          <span className="badge badge-muted">{servers.length} 个服务</span>
        </h2>
        {servers.length > 6 && (
          <button className="btn btn-sm" onClick={() => setExpanded((v) => !v)}>
            {expanded ? '收起列表' : `展开全部 ${servers.length} 个`}
          </button>
        )}
      </div>

      <div className="grid-3">
        <div className="field">
          <label>兜底 DNS 服务器 (dns.final)</label>
          <select className="select mono" value={dns.final || ''} onChange={(e) => setDnsField(['final'], e.target.value || undefined)}>
            <option value="">（默认首个服务器）</option>
            {analysis.dnsServerTags.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="field">
          <label>全局解析策略 (dns.strategy)</label>
          <select className="select mono" value={dns.strategy || ''} onChange={(e) => setDnsField(['strategy'], e.target.value || undefined)}>
            {DNS_STRATEGIES.map((st) => <option key={st} value={st}>{st || '默认 (双栈)'}</option>)}
          </select>
        </div>
        <div className="field">
          <label>EDNS 客户端子网 (client_subnet，可选)</label>
          <input
            className="input mono"
            placeholder="如 223.5.5.0/24"
            value={dns.client_subnet || ''}
            onChange={(e) => setDnsField(['client_subnet'], e.target.value.trim() || undefined)}
          />
        </div>
      </div>

      <div className="grid-3">
        <div className="switch-row">
          <div><strong>reverse_mapping</strong><div className="muted">保存 IP→域名反向映射辅助分流</div></div>
          <label className="toggle">
            <input type="checkbox" checked={Boolean(dns.reverse_mapping)} onChange={(e) => setDnsField(['reverse_mapping'], e.target.checked)} />
            <span className="toggle-slider" />
          </label>
        </div>
        <div className="switch-row">
          <div><strong>disable_cache</strong><div className="muted">禁用内存 DNS 缓存</div></div>
          <label className="toggle">
            <input type="checkbox" checked={Boolean(dns.disable_cache)} onChange={(e) => setDnsField(['disable_cache'], e.target.checked || undefined)} />
            <span className="toggle-slider" />
          </label>
        </div>
        <div className="switch-row">
          <div><strong>disable_expire</strong><div className="muted">禁用 DNS TTL 过期清理</div></div>
          <label className="toggle">
            <input type="checkbox" checked={Boolean(dns.disable_expire)} onChange={(e) => setDnsField(['disable_expire'], e.target.checked || undefined)} />
            <span className="toggle-slider" />
          </label>
        </div>
      </div>

      <div className="sub-card">
        <div className="row-between">
          <strong>FakeIP 虚拟地址池（1.14+ type="fakeip" 服务）</strong>
          {!fakeSrv ? (
            <button className="btn btn-xs" onClick={handleEnableFakeIp}><Plus className="ico-sm" strokeWidth={1.75} />一键启用 FakeIP 服务</button>
          ) : (
            <span className="badge badge-emerald mono">tag: {fakeSrv.tag}</span>
          )}
        </div>
        {fakeSrv && (
          <div className="grid-2">
            <div className="field">
              <label>IPv4 FakeIP 网段 (inet4_range)</label>
              <input
                className="input mono"
                value={fakeSrv.inet4_range || ''}
                placeholder="198.18.0.0/15"
                onChange={(e) => setDnsField(['servers', fakeIdx, 'inet4_range'], e.target.value.trim() || undefined)}
              />
            </div>
            <div className="field">
              <label>IPv6 FakeIP 网段 (inet6_range，留空关闭 FakeIP v6)</label>
              <div className="row">
                <input
                  className="input mono"
                  style={{ flex: 1 }}
                  value={fakeSrv.inet6_range || ''}
                  placeholder="如 fc00::/18（留空仅 v4 FakeIP）"
                  onChange={(e) => setDnsField(['servers', fakeIdx, 'inet6_range'], e.target.value.trim() || undefined)}
                />
                {!fakeSrv.inet6_range ? (
                  <button className="btn btn-xs" onClick={() => setDnsField(['servers', fakeIdx, 'inet6_range'], 'fc00::/18')}>填 fc00::/18</button>
                ) : (
                  <button className="btn btn-xs" onClick={() => setDnsField(['servers', fakeIdx, 'inet6_range'], undefined)}>清空 v6</button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="sub-card">
        <div className="row-between">
          <strong>新增 DNS 服务器</strong>
          <div className="row">
            <span className="muted">常用预设：</span>
            <button className="btn btn-xs" onClick={() => addServerObj({ type: 'quic', tag: 'alidns-quic', server: '223.5.5.5' })}><Plus className="ico-sm" strokeWidth={1.75} />阿里 DoQ</button>
            <button className="btn btn-xs" onClick={() => addServerObj({ type: 'https', tag: 'dnspod-doh', server: '1.12.12.12', path: '/dns-query' })}><Plus className="ico-sm" strokeWidth={1.75} />腾讯 DoH</button>
            <button className="btn btn-xs" onClick={() => addServerObj({ type: 'https', tag: 'cf-doh', server: '1.1.1.1', path: '/dns-query', ...(analysis.primaryProxyTag ? { detour: analysis.primaryProxyTag } : {}) })}><Plus className="ico-sm" strokeWidth={1.75} />Cloudflare DoH</button>
            <button className="btn btn-xs" onClick={() => addServerObj({ type: 'local', tag: 'local-dns' })}><Plus className="ico-sm" strokeWidth={1.75} />系统 Local</button>
          </div>
        </div>
        <div className="grid-3">
          <div className="field">
            <label>标识 (tag) & 协议类型 (type)</label>
            <div className="row">
              <input className="input mono" style={{ flex: 1 }} placeholder="tag (如 google-doh)" value={newTag} onChange={(e) => setNewTag(e.target.value)} />
              <select className="select mono" style={{ width: 112 }} value={newType} onChange={(e) => setNewType(e.target.value)}>
                {DNS_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label>服务器地址 (server)</label>
            <input
              className="input mono"
              disabled={['local', 'dhcp', 'fakeip'].includes(newType)}
              placeholder={['local', 'dhcp', 'fakeip'].includes(newType) ? '该类型无需地址' : '如 8.8.8.8 或 dns.alidns.com'}
              value={newHost}
              onChange={(e) => setNewHost(e.target.value)}
            />
          </div>
          <div className="field">
            <label>代理出站 (detour，可选)</label>
            <div className="row">
              <select className="select mono" style={{ flex: 1 }} value={newDetour} onChange={(e) => setNewDetour(e.target.value)}>
                <option value="">直连 / 默认</option>
                {analysis.outboundTags.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button className="btn btn-sm" onClick={handleAddCustom}><Plus className="ico-sm" strokeWidth={1.75} />添加</button>
            </div>
          </div>
        </div>
      </div>

      <div className="grid-2">
        {visibleServers.map(({ s, i }) => {
          const resSrv = typeof s?.domain_resolver === 'string' ? s.domain_resolver : (s?.domain_resolver?.server || '');
          const isLegacyAddr = !s?.type && typeof s?.address === 'string';
          return (
            <div key={`${s?.tag || i}-${i}`} className="sub-card">
              <div className="row-between">
                <div className="row">
                  <strong className="mono">{s?.tag || `#${i + 1}`}</strong>
                  <span className="badge badge-sky mono">{s?.type || 'legacy-1.11'}</span>
                  {s?.detour && <span className="badge badge-purple mono">→ {s.detour}</span>}
                </div>
                <div className="row">
                  <button
                    className="btn btn-xs"
                    onClick={() => {
                      void prompt({ title: `重命名 DNS 服务器「${s?.tag}」`, defaultValue: s?.tag || '' }).then((next) => {
                        if (next) handleRenameDnsServer(i, String(s?.tag || ''), next);
                      });
                    }}
                  >
                    重命名
                  </button>
                  <button
                    className="btn btn-xs btn-rose"
                    onClick={() => {
                      onUpdateConfig(removeJsoncArrayItem(rawConfig, ['dns', 'servers'], i));
                      onNotify(`已删除 DNS 服务器「${s?.tag || i}」`);
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>

              {isLegacyAddr ? (
                <div className="field">
                  <label>旧版地址 (address)</label>
                  <input className="input mono" value={s.address || ''} onChange={(e) => setDnsField(['servers', i, 'address'], e.target.value)} />
                </div>
              ) : s?.type !== 'fakeip' && s?.type !== 'hosts' && s?.type !== 'local' && s?.type !== 'dhcp' && s?.type !== 'tailscale' ? (
                <div className="grid-2">
                  <div className="field">
                    <label>服务器 (server)</label>
                    <input className="input mono" value={s?.server || ''} onChange={(e) => setDnsField(['servers', i, 'server'], e.target.value)} />
                  </div>
                  <div className="field">
                    <label>{s?.type === 'https' || s?.type === 'h3' ? 'DoH 路径 (path)' : '端口 (server_port)'}</label>
                    {s?.type === 'https' || s?.type === 'h3' ? (
                      <input className="input mono" placeholder="/dns-query" value={s?.path ?? ''} onChange={(e) => setDnsField(['servers', i, 'path'], e.target.value || undefined)} />
                    ) : (
                      <input
                        type="number"
                        className="input mono"
                        placeholder="默认端口"
                        value={s?.server_port ?? ''}
                        onChange={(e) => setDnsField(['servers', i, 'server_port'], e.target.value === '' ? undefined : Number(e.target.value))}
                      />
                    )}
                  </div>
                </div>
              ) : null}

              {s?.type !== 'fakeip' && s?.type !== 'hosts' && (
                <div className="grid-2">
                  <div className="field">
                    <label>转发通道 (detour)</label>
                    <select className="select mono" value={s?.detour || ''} onChange={(e) => setDnsField(['servers', i, 'detour'], e.target.value || undefined)}>
                      <option value="">默认直连</option>
                      {analysis.outboundTags.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label>前置域名解析器 (domain_resolver)</label>
                    <select
                      className="select mono"
                      value={resSrv}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) setDnsField(['servers', i, 'domain_resolver'], undefined);
                        else if (typeof s?.domain_resolver === 'object') setDnsField(['servers', i, 'domain_resolver', 'server'], val);
                        else setDnsField(['servers', i, 'domain_resolver'], { server: val, strategy: 'prefer_ipv4' });
                      }}
                    >
                      <option value="">无（纯 IP 免解析）</option>
                      {analysis.dnsServerTags.filter((t) => t !== s?.tag).map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
