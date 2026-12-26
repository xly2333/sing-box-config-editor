import { Plus } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { insertJsoncArrayItem, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
import { isRecord, toStringArray } from '../core/analyzerHelpers';
import { InboundPresets } from './inboundPresets';
import { CheckedInput, fieldText, isPort, parseCsvList } from './featuresInputs';
import type { Box4ConfigInfo, ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  activeBox4: Box4ConfigInfo | null;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

const INBOUND_TYPES = ['tun', 'ebpf', 'tproxy', 'redirect', 'mixed', 'socks', 'http', 'direct'];

const CsvInput: React.FC<{
  label: string;
  value: string;
  placeholder?: string;
  className?: string;
  onCommit: (raw: string) => void;
}> = ({ label, value, placeholder, className = 'input mono', onCommit }) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  return (
    <input aria-label={label}
      className={className}
      placeholder={placeholder}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== value) onCommit(draft); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
    />
  );
};

export const InboundsManagerCard: React.FC<Props> = ({ rawConfig, activeBox4, analysis, onUpdateConfig, onNotify }) => {
  const cfg = analysis.parsed || {};
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const tproxyIdx = inbounds.findIndex((i) => i?.type === 'tproxy');

  const [newType, setNewType] = useState('mixed');
  const hasCnip = analysis.expandedRuleSets.some(r => r?.tag === 'cnip');

  const setInb = (idx: number, subPath: (string | number)[], val: unknown) => {
    onUpdateConfig(patchJsonc(rawConfig, ['inbounds', idx, ...subPath], val));
  };

  const handleAddInbound = () => {
    const existingTags = new Set(inbounds.map((i) => fieldText(i?.tag)));
    let tag = `${newType}-in`;
    let seq = 2;
    while (existingTags.has(tag)) tag = `${newType}-in-${seq++}`;

    let obj: Record<string, any> = { type: newType, tag };
    if (newType === 'tun') {
      obj = {
        type: 'tun',
        tag,
        mtu: 1400,
        address: ['10.8.0.1/24', 'fdfe:dcba:9876::1/126'],
        route_exclude_address: ['192.168.0.0/16', '172.16.0.0/12', '100.64.0.0/10', 'fd7a:115c:a1e0::/48'],
        auto_route: true,
        strict_route: false
      };
    } else if (newType === 'ebpf') {
      obj = {
        type: 'ebpf',
        tag,
        local: {
          enabled: true,
          ...(hasCnip ? { bypass_rule_set: ['cnip'] } : {}),
          bypass_exclude: ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']
        }
      };
    } else if (newType === 'tproxy') {
      obj = { type: 'tproxy', tag, listen: '::', listen_port: 1536 };
    } else if (newType === 'redirect') {
      obj = { type: 'redirect', tag, listen: '::', listen_port: 9797 };
    } else {
      obj = { type: newType, tag, listen: '127.0.0.1', listen_port: newType === 'socks' ? 1080 : newType === 'http' ? 8080 : 7080 };
    }

    const next = Array.isArray(cfg.inbounds)
      ? insertJsoncArrayItem(rawConfig, ['inbounds'], inbounds.length, obj)
      : patchJsonc(rawConfig, ['inbounds'], [obj]);
    onUpdateConfig(next);
    onNotify(`已添加入站「${tag}」(${newType})`);
  };

  if (cfg.inbounds !== undefined && !Array.isArray(cfg.inbounds)) {
    return <div className="card">inbounds 应为数组，请在 JSONC 树或源码中修正。</div>;
  }

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          入站管理
          <span className="badge badge-muted">{inbounds.length} 个入站</span>
        </h2>
        <div className="row">
          <select aria-label="新增入站类型" className="select mono" style={{ width: 118, padding: '4px 8px' }} value={newType} onChange={(e) => setNewType(e.target.value)}>
            {INBOUND_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <button className="btn btn-sm" onClick={handleAddInbound}><Plus className="ico-sm" strokeWidth={1.75} />新增入站</button>
        </div>
      </div>

      <InboundPresets rawConfig={rawConfig} activeBox4={activeBox4} port={inbounds[tproxyIdx]?.listen_port}
        onUpdateConfig={onUpdateConfig} onNotify={onNotify} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {inbounds.map((inb, idx) => {
          if (!isRecord(inb) || typeof inb.type !== 'string' || !inb.type ||
            (inb.tag !== undefined && typeof inb.tag !== 'string') ||
            (inb.type === 'ebpf' && inb.local !== undefined && !isRecord(inb.local))) {
            return <div key={idx} className="field-error">入站 #{idx + 1} 格式无效，请在 JSONC 树或源码中修正。</div>;
          }
          const typ = inb.type.toLowerCase();
          const addrs = toStringArray(inb.address).join(', ');
          const exclAddrs = toStringArray(inb.route_exclude_address).join(', ');
          const ebpfBypassRs = toStringArray(inb.local?.bypass_rule_set).join(', ');
          const ebpfExcl = toStringArray(inb.local?.bypass_exclude).join(', ');

          return (
            <div key={`${inb?.tag || idx}-${idx}`} className="sub-card" style={{ gap: 9 }}>
              <div className="row-between">
                <div className="row">
                  <strong className="mono">{inb?.tag || `#${idx + 1}`}</strong>
                  <span className="badge badge-sky mono">{typ}</span>
                  {isPort(fieldText(inb.listen_port)) && <span className="badge badge-emerald mono">:{inb.listen_port}</span>}
                </div>
                <button
                  className="btn btn-xs btn-rose"
                  onClick={() => {
                    onUpdateConfig(removeJsoncArrayItem(rawConfig, ['inbounds'], idx));
                    onNotify(`已删除入站「${inb?.tag || typ}」`);
                  }}
                >
                  删除此入站
                </button>
              </div>

              {typ === 'tun' && (
                <>
                  <div className="grid-3">
                    <div className="field">
                      <label>网卡名 (interface_name)</label>
                      <input aria-label="网卡名" className="input mono" placeholder="留空自动 / tun0" value={fieldText(inb.interface_name)} onChange={(e) => setInb(idx, ['interface_name'], e.target.value.trim() || undefined)} />
                    </div>
                    <div className="field">
                      <label>MTU</label>
                      <CheckedInput kind="mtu" label="MTU" optional placeholder="1400" value={inb.mtu}
                        onCommit={value => setInb(idx, ['mtu'], value)} />
                    </div>
                    <div className="field">
                      <label>协议栈 (stack，1.14+ 建议留空默认)</label>
                      <select aria-label="协议栈" className="select mono" value={fieldText(inb.stack)} onChange={(e) => setInb(idx, ['stack'], e.target.value || undefined)}>
                        <option value="">默认内置栈（推荐）</option>
                        <option value="system">system</option>
                        <option value="gvisor">gvisor</option>
                        <option value="mixed">mixed</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label>TUN 虚拟网段 (address，逗号分隔 v4/v6 CIDR)</label>
                      <CsvInput label="TUN 虚拟网段" value={addrs} onCommit={(raw) => setInb(idx, ['address'], parseCsvList(raw))} />
                    </div>
                    <div className="field">
                      <label>排除绕过网段 (route_exclude_address，保护局域网/Tailscale)</label>
                      <CsvInput label="TUN 排除绕过网段"
                        placeholder="192.168.0.0/16, 100.64.0.0/10"
                        value={exclAddrs}
                        onCommit={(raw) => {
                          const list = parseCsvList(raw);
                          setInb(idx, ['route_exclude_address'], list.length ? list : undefined);
                        }}
                      />
                    </div>
                  </div>
                  <div className="grid-3">
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.auto_route)} onChange={(e) => setInb(idx, ['auto_route'], e.target.checked)} />
                      auto_route（自动接管路由）
                    </label>
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.strict_route)} onChange={(e) => setInb(idx, ['strict_route'], e.target.checked)} />
                      strict_route（Windows 游戏建议关）
                    </label>
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.auto_redirect)} onChange={(e) => setInb(idx, ['auto_redirect'], e.target.checked || undefined)} />
                      auto_redirect（Linux/Android nftables 加速）
                    </label>
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.endpoint_independent_nat)} onChange={(e) => setInb(idx, ['endpoint_independent_nat'], e.target.checked || undefined)} />
                      endpoint_independent_nat（全锥形 NAT）
                    </label>
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.udp_fragment)} onChange={(e) => setInb(idx, ['udp_fragment'], e.target.checked || undefined)} />
                      udp_fragment（允许 UDP 分片）
                    </label>
                  </div>
                </>
              )}

              {typ === 'ebpf' && (
                <>
                  <div className="grid-3">
                    <label className="check-pill">
                      <input type="checkbox" checked={inb.local?.enabled !== false} onChange={(e) => setInb(idx, ['local', 'enabled'], e.target.checked)} />
                      local.enabled（本机 cgroup 接管）
                    </label>
                    <label className="check-pill">
                      <input type="checkbox" checked={inb.local?.ipv6 !== false} onChange={(e) => setInb(idx, ['local', 'ipv6'], e.target.checked ? undefined : false)} />
                      local.ipv6（接管本机 IPv6 套接字）
                    </label>
                    <div className="field">
                      <label>DNS 接管模式 (local.dns_mode)</label>
                      <select aria-label="DNS 接管模式" className="select mono" value={fieldText(inb.local?.dns_mode)} onChange={(e) => setInb(idx, ['local', 'dns_mode'], e.target.value || undefined)}>
                        <option value="">hijack（默认优先劫持 53 端口）</option>
                        <option value="respect_policy">respect_policy（先走旁路策略）</option>
                        <option value="off">off（不劫持 53 端口）</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label>内核级直通规则集 (local.bypass_rule_set)</label>
                      <div className="row">
                        <CsvInput label="内核级直通规则集"
                          className="input mono flex-1"
                          placeholder="如 cnip"
                          value={ebpfBypassRs}
                          onCommit={(raw) => {
                            const list = parseCsvList(raw);
                            setInb(idx, ['local', 'bypass_rule_set'], list.length ? list : undefined);
                          }}
                        />
                        {hasCnip && !parseCsvList(ebpfBypassRs).includes('cnip') && (
                          <button type="button" className="btn btn-xs" onClick={() => setInb(idx, ['local', 'bypass_rule_set'], [...parseCsvList(ebpfBypassRs), 'cnip'])}>
                            <Plus className="ico-sm" strokeWidth={1.75} />cnip
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="field">
                      <label>排除绕过网段 (local.bypass_exclude)</label>
                      <CsvInput label="内核排除绕过网段"
                        placeholder="100.64.0.0/10, fd7a:115c:a1e0::/48"
                        value={ebpfExcl}
                        onCommit={(raw) => {
                          const list = parseCsvList(raw);
                          setInb(idx, ['local', 'bypass_exclude'], list.length ? list : undefined);
                        }}
                      />
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label>cgroup_path（留空自动探测根 cgroupv2）</label>
                      <input aria-label="cgroup 路径" className="input mono" placeholder="默认自动探测" value={fieldText(inb.local?.cgroup_path)} onChange={(e) => setInb(idx, ['local', 'cgroup_path'], e.target.value.trim() || undefined)} />
                    </div>
                    <div className="field">
                      <label>绕过端口 (local.bypass_port，逗号分隔)</label>
                      <CheckedInput kind="ports" label="绕过端口" optional placeholder="如 41641, 3478"
                        value={inb.local?.bypass_port} onCommit={value => setInb(idx, ['local', 'bypass_port'], value)} />
                    </div>
                  </div>
                </>
              )}

              {typ !== 'tun' && typ !== 'ebpf' && (
                <>
                  <div className="grid-3">
                    <div className="field">
                      <label>监听地址 (listen)</label>
                      <input aria-label="监听地址" className="input mono" placeholder="127.0.0.1" value={fieldText(inb.listen)} onChange={(e) => setInb(idx, ['listen'], e.target.value)} />
                    </div>
                    <div className="field">
                      <label>监听端口 (listen_port)</label>
                      <CheckedInput kind="port" label="监听端口" placeholder="7080" value={inb.listen_port}
                        onCommit={value => setInb(idx, ['listen_port'], value)} />
                    </div>
                    <div className="field">
                      <label>传输层 (network)</label>
                      <select aria-label="传输层协议" className="select mono" value={fieldText(inb.network)} onChange={(e) => setInb(idx, ['network'], e.target.value || undefined)}>
                        <option value="">TCP + UDP（默认）</option>
                        <option value="tcp">仅 TCP</option>
                        <option value="udp">仅 UDP</option>
                      </select>
                    </div>
                  </div>
                  <div className="row">
                    {(typ === 'mixed' || typ === 'http') && (
                      <label className="check-pill">
                        <input type="checkbox" checked={Boolean(inb.set_system_proxy)} onChange={(e) => setInb(idx, ['set_system_proxy'], e.target.checked || undefined)} />
                        自动设为系统代理 (set_system_proxy)
                      </label>
                    )}
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.tcp_fast_open)} onChange={(e) => setInb(idx, ['tcp_fast_open'], e.target.checked || undefined)} />
                      TCP Fast Open
                    </label>
                    <label className="check-pill">
                      <input type="checkbox" checked={Boolean(inb.tcp_multi_path)} onChange={(e) => setInb(idx, ['tcp_multi_path'], e.target.checked || undefined)} />
                      MPTCP (tcp_multi_path)
                    </label>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
