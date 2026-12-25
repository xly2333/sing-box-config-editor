import { Plus } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { insertJsoncArrayItem, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';
import { switchPlatformInbounds, syncBox4Inbound } from '../core/presets';
import type { Box4ConfigInfo, ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  activeBox4: Box4ConfigInfo | null;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

const INBOUND_TYPES = ['tun', 'ebpf', 'tproxy', 'redirect', 'mixed', 'socks', 'http', 'direct'];

function parseCsvList(s: string): string[] {
  return s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
}

function parseNumCsvList(s: string): number[] {
  return parseCsvList(s).map(Number).filter((n) => Number.isInteger(n) && n >= 0);
}

const CsvInput: React.FC<{
  value: string;
  placeholder?: string;
  className?: string;
  onCommit: (raw: string) => void;
}> = ({ value, placeholder, className = 'input mono', onCommit }) => {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  return (
    <input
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

  const [tproxyPortInput, setTproxyPortInput] = useState<number>(activeBox4?.tproxyPort || inbounds[tproxyIdx]?.listen_port || 1536);
  const [newType, setNewType] = useState('mixed');

  useEffect(() => {
    if (activeBox4?.tproxyPort) setTproxyPortInput(activeBox4.tproxyPort);
  }, [activeBox4?.tproxyPort]);

  const setInb = (idx: number, subPath: (string | number)[], val: unknown) => {
    onUpdateConfig(patchJsonc(rawConfig, ['inbounds', idx, ...subPath], val));
  };

  const handleAddInbound = () => {
    const existingTags = new Set(inbounds.map((i) => String(i?.tag || '')));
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
      const hasCnip = analysis.expandedRuleSets.some((r) => r.tag === 'cnip');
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

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          入站管理
          <span className="badge badge-muted">{inbounds.length} 个入站</span>
        </h2>
        <div className="row">
          <select className="select mono" style={{ width: 118, padding: '4px 8px' }} value={newType} onChange={(e) => setNewType(e.target.value)}>
            {INBOUND_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <button className="btn btn-sm" onClick={handleAddInbound}><Plus className="ico-sm" strokeWidth={1.75} />新增入站</button>
        </div>
      </div>

      <div className="muted">
        快捷预设（保留已有 <span className="mono">mixed / socks / http / direct</span> 辅助端口）：
      </div>
      <div className="row">
        {activeBox4 && (
          <button
            className="btn btn-sm"
            onClick={() => { onUpdateConfig(syncBox4Inbound(rawConfig, activeBox4)); onNotify('已按 box4 配置自动对齐入站与端口'); }}
          >
            按 box4 对齐 ({activeBox4.proxyMethod})
          </button>
        )}
        <button className="btn btn-sm" onClick={() => { onUpdateConfig(switchPlatformInbounds(rawConfig, 'android-ebpf')); onNotify('已切换为 Android eBPF 入站'); }}>
          切为 Android eBPF
        </button>
        <div className="row">
          <input
            type="number"
            className="input mono"
            style={{ width: 82, padding: '4px 8px' }}
            value={tproxyPortInput}
            onChange={(e) => setTproxyPortInput(Number(e.target.value))}
          />
          <button className="btn btn-sm" onClick={() => { onUpdateConfig(switchPlatformInbounds(rawConfig, 'box4-tproxy', tproxyPortInput)); onNotify(`已切换为 TPROXY (:${tproxyPortInput})`); }}>
            切为 TPROXY
          </button>
          <button className="btn btn-sm" onClick={() => { const p = activeBox4?.redirPort || (tproxyPortInput !== 1536 ? tproxyPortInput : 9797); onUpdateConfig(switchPlatformInbounds(rawConfig, 'box4-redirect', p)); onNotify(`已切换为 REDIRECT (:${p})`); }}>
            切为 REDIRECT
          </button>
        </div>
        <button className="btn btn-sm" onClick={() => { onUpdateConfig(switchPlatformInbounds(rawConfig, 'windows-tun')); onNotify('已切换为 Windows TUN + Mixed 入站'); }}>
          切为 Windows TUN
        </button>
        <button className="btn btn-sm" onClick={() => { onUpdateConfig(switchPlatformInbounds(rawConfig, 'mixed-only')); onNotify('已切换为仅 Mixed 本地入站'); }}>
          仅 Mixed 本地
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {inbounds.map((inb, idx) => {
          const typ = String(inb?.type || '').toLowerCase();
          const addrs = Array.isArray(inb?.address) ? inb.address.join(', ') : (inb?.address || '');
          const exclAddrs = Array.isArray(inb?.route_exclude_address) ? inb.route_exclude_address.join(', ') : '';
          const ebpfBypassRs = Array.isArray(inb?.local?.bypass_rule_set) ? inb.local.bypass_rule_set.join(', ') : (inb?.local?.bypass_rule_set || '');
          const ebpfExcl = Array.isArray(inb?.local?.bypass_exclude) ? inb.local.bypass_exclude.join(', ') : '';
          const ebpfPorts = Array.isArray(inb?.local?.bypass_port) ? inb.local.bypass_port.join(', ') : '';

          return (
            <div key={`${inb?.tag || idx}-${idx}`} className="sub-card" style={{ gap: 9 }}>
              <div className="row-between">
                <div className="row">
                  <strong className="mono">{inb?.tag || `#${idx + 1}`}</strong>
                  <span className="badge badge-sky mono">{typ}</span>
                  {inb?.listen_port && <span className="badge badge-emerald mono">:{inb.listen_port}</span>}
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
                      <input className="input mono" placeholder="留空自动 / tun0" value={inb.interface_name || ''} onChange={(e) => setInb(idx, ['interface_name'], e.target.value.trim() || undefined)} />
                    </div>
                    <div className="field">
                      <label>MTU</label>
                      <input
                        type="number"
                        className="input mono"
                        placeholder="1400"
                        value={inb.mtu ?? ''}
                        onChange={(e) => setInb(idx, ['mtu'], e.target.value === '' ? undefined : Number(e.target.value))}
                      />
                    </div>
                    <div className="field">
                      <label>协议栈 (stack，1.14+ 建议留空默认)</label>
                      <select className="select mono" value={inb.stack || ''} onChange={(e) => setInb(idx, ['stack'], e.target.value || undefined)}>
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
                      <CsvInput value={addrs} onCommit={(raw) => setInb(idx, ['address'], parseCsvList(raw))} />
                    </div>
                    <div className="field">
                      <label>排除绕过网段 (route_exclude_address，保护局域网/Tailscale)</label>
                      <CsvInput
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
                      <select className="select mono" value={inb.local?.dns_mode || ''} onChange={(e) => setInb(idx, ['local', 'dns_mode'], e.target.value || undefined)}>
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
                        <CsvInput
                          className="input mono flex-1"
                          placeholder="如 cnip"
                          value={ebpfBypassRs}
                          onCommit={(raw) => {
                            const list = parseCsvList(raw);
                            setInb(idx, ['local', 'bypass_rule_set'], list.length ? list : undefined);
                          }}
                        />
                        {analysis.expandedRuleSets.some((r) => r.tag === 'cnip') && !parseCsvList(String(ebpfBypassRs)).includes('cnip') && (
                          <button type="button" className="btn btn-xs" onClick={() => setInb(idx, ['local', 'bypass_rule_set'], [...parseCsvList(String(ebpfBypassRs)), 'cnip'])}>
                            + cnip
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="field">
                      <label>排除绕过网段 (local.bypass_exclude)</label>
                      <CsvInput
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
                      <input className="input mono" placeholder="默认自动探测" value={inb.local?.cgroup_path || ''} onChange={(e) => setInb(idx, ['local', 'cgroup_path'], e.target.value.trim() || undefined)} />
                    </div>
                    <div className="field">
                      <label>绕过端口 (local.bypass_port，逗号分隔)</label>
                      <CsvInput
                        placeholder="如 41641, 3478"
                        value={ebpfPorts}
                        onCommit={(raw) => {
                          const nums = parseNumCsvList(raw);
                          setInb(idx, ['local', 'bypass_port'], nums.length ? nums : undefined);
                        }}
                      />
                    </div>
                  </div>
                </>
              )}

              {typ !== 'tun' && typ !== 'ebpf' && (
                <>
                  <div className="grid-3">
                    <div className="field">
                      <label>监听地址 (listen)</label>
                      <input className="input mono" placeholder="127.0.0.1" value={inb.listen ?? ''} onChange={(e) => setInb(idx, ['listen'], e.target.value)} />
                    </div>
                    <div className="field">
                      <label>监听端口 (listen_port)</label>
                      <input type="number" className="input mono" placeholder="7080" value={inb.listen_port ?? ''} onChange={(e) => setInb(idx, ['listen_port'], e.target.value === '' ? undefined : Number(e.target.value))} />
                    </div>
                    <div className="field">
                      <label>传输层 (network)</label>
                      <select className="select mono" value={inb.network || ''} onChange={(e) => setInb(idx, ['network'], e.target.value || undefined)}>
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
