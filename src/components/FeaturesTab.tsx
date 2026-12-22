import React, { useEffect, useMemo, useState } from 'react';
import { Braces, Cpu, LayoutGrid, Network, Smartphone } from 'lucide-react';
import { patchJsonc } from '../core/jsonc';
import {
  applyAntiCheatShield,
  applyIpv6Mode,
  extractGameDomains,
  syncGameDomains
} from '../core/presets';
import { InboundsManagerCard } from './InboundsManagerCard';
import { JsonTreeCard } from './JsonTreeCard';
import { SystemServicesCard } from './SystemServicesCard';
import { TailscaleCard } from './TailscaleCard';
import type { Box4ConfigInfo, Box4ExtraInfo, ConfigAnalysis, EnvInfo, PlatformBridge } from '../core/types';

type FeaturesSubView = 'all' | 'network' | 'mobile' | 'system' | 'tree';

interface Props {
  bridge?: PlatformBridge;
  rawConfig: string;
  env: EnvInfo | null;
  activeBox4: Box4ConfigInfo | null;
  analysis: ConfigAnalysis;
  onRefreshEnv: () => Promise<void>;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const FeaturesTab: React.FC<Props> = ({
  bridge,
  rawConfig,
  env,
  activeBox4,
  analysis,
  onRefreshEnv,
  onUpdateConfig,
  onNotify
}) => {
  const [subView, setSubView] = useState<FeaturesSubView>('all');
  const cfg = analysis.parsed || {};
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');

  const gameDomainsInfo = useMemo(() => extractGameDomains(cfg), [cfg]);
  const [newGameDomain, setNewGameDomain] = useState('');

  const [b4Extra, setB4Extra] = useState<Box4ExtraInfo | null>(null);
  const [b4Busy, setB4Busy] = useState(false);
  const [b4Mode, setB4Mode] = useState<number>(0);
  const [b4Ipv6, setB4Ipv6] = useState<boolean>(true);
  const [b4BlockQuic, setB4BlockQuic] = useState<boolean>(false);
  const [b4Perf, setB4Perf] = useState<boolean>(false);
  const [b4AppEnable, setB4AppEnable] = useState<boolean>(false);
  const [b4AppMode, setB4AppMode] = useState<string>('blacklist');
  const [b4BypassApps, setB4BypassApps] = useState<string>('');
  const [b4ProxyApps, setB4ProxyApps] = useState<string>('');

  const loadBox4Extra = async () => {
    if (!bridge?.getBox4Extra) return;
    try {
      const ex = await bridge.getBox4Extra();
      setB4Extra(ex);
      if (ex.available) {
        setB4Mode(ex.proxyMode ?? 0);
        setB4Ipv6((ex.proxyIpv6 ?? 0) === 1);
        setB4BlockQuic(Boolean(ex.blockQuic));
        setB4Perf(Boolean(ex.perfMode));
        setB4AppEnable(Boolean(ex.appProxyEnable));
        setB4AppMode(ex.appProxyMode || 'blacklist');
        setB4BypassApps(ex.bypassAppsList || '');
        setB4ProxyApps(ex.proxyAppsList || '');
      }
    } catch { /* ignore */ }
  };

  useEffect(() => {
    void loadBox4Extra();
  }, [bridge, env?.box4]);

  const handleSaveBox4Settings = async () => {
    if (!bridge?.updateBox4Settings) return;
    setB4Busy(true);
    try {
      const r = await bridge.updateBox4Settings({
        PROXY_MODE: b4Mode,
        PROXY_IPV6: b4Ipv6 ? 1 : 0,
        BLOCK_QUIC: b4BlockQuic,
        PERFORMANCE_MODE: b4Perf,
        APP_PROXY_ENABLE: b4AppEnable,
        APP_PROXY_MODE: b4AppMode,
        BYPASS_APPS_LIST: b4BypassApps.trim(),
        PROXY_APPS_LIST: b4ProxyApps.trim()
      });
      if (r.ok) {
        onNotify(r.message || '已更新 tproxy.conf 设置');
        await loadBox4Extra();
        await onRefreshEnv();
      } else {
        onNotify(r.error || '更新 tproxy.conf 失败', false);
      }
    } catch (e: any) {
      onNotify(`保存失败: ${e?.message || e}`, false);
    } finally {
      setB4Busy(false);
    }
  };

  const setPath = (path: (string | number)[], val: unknown) => {
    onUpdateConfig(patchJsonc(rawConfig, path, val));
  };

  const handleAddGameDomain = () => {
    const clean = newGameDomain.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (!clean) return;
    onUpdateConfig(syncGameDomains(rawConfig, [...gameDomainsInfo.domains, clean]));
    setNewGameDomain('');
    onNotify(`已同步添加 ${clean} 到 DNS 与路由两处直连规则`);
  };

  const handleRemoveGameDomain = (d: string) => {
    onUpdateConfig(syncGameDomains(rawConfig, gameDomainsInfo.domains.filter((x) => x !== d)));
  };

  return (
    <>
      <div className="subnav-bar">
        <button className={`subnav-pill ${subView === 'all' ? 'active' : ''}`} onClick={() => setSubView('all')}>
          <LayoutGrid className="ico-sm" strokeWidth={1.75} />
          全部
        </button>
        <button className={`subnav-pill ${subView === 'network' ? 'active' : ''}`} onClick={() => setSubView('network')}>
          <Network className="ico-sm" strokeWidth={1.75} />
          IPv6 与入站 ({inbounds.length})
        </button>
        <button className={`subnav-pill ${subView === 'mobile' ? 'active' : ''}`} onClick={() => setSubView('mobile')}>
          <Smartphone className="ico-sm" strokeWidth={1.75} />
          Box4 / Tailscale / 反作弊
        </button>
        <button className={`subnav-pill ${subView === 'system' ? 'active' : ''}`} onClick={() => setSubView('system')}>
          <Cpu className="ico-sm" strokeWidth={1.75} />
          核心与服务
        </button>
        <button className={`subnav-pill ${subView === 'tree' ? 'active' : ''}`} onClick={() => setSubView('tree')}>
          <Braces className="ico-sm" strokeWidth={1.75} />
          JSONC 树
        </button>
      </div>

      {(subView === 'all' || subView === 'network') && (
        <>
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">IPv6 策略一键联动</h2>
              <span className="badge badge-sky">
                当前：{analysis.ipv6Mode === 'direct-only' ? '仅直连双栈 · 代理禁 v6' : analysis.ipv6Mode === 'disabled' ? '纯 IPv4' : analysis.ipv6Mode === 'dual-stack' ? '全双栈' : '自定义'}
              </span>
            </div>
            <div className="muted">
              无损适配单/双栈 <span className="mono">fakeip</span>、对象式 <span className="mono">domain_resolver</span>、<span className="mono">tun.address</span> 及游戏独立 AAAA 规则。
            </div>
            <div className="row">
              <button
                className={`btn ${analysis.ipv6Mode === 'direct-only' ? 'btn-primary' : ''}`}
                onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'direct-only')); onNotify('已切换为【仅直连双栈 · 代理禁 v6】'); }}
              >
                仅直连双栈 · 代理禁 v6（推荐）
              </button>
              <button
                className={`btn ${analysis.ipv6Mode === 'disabled' ? 'btn-primary' : ''}`}
                onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'disabled')); onNotify('已切换为【纯 IPv4（自动清理 FakeIP v6）】'); }}
              >
                纯 IPv4（禁用 IPv6）
              </button>
              <button
                className={`btn ${analysis.ipv6Mode === 'dual-stack' ? 'btn-primary' : ''}`}
                onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'dual-stack')); onNotify('已切换为【全双栈（保留精细分流）】'); }}
              >
                全双栈（节点支持 IPv6 时用）
              </button>
            </div>
          </div>

          <InboundsManagerCard
            rawConfig={rawConfig}
            activeBox4={activeBox4}
            analysis={analysis}
            onUpdateConfig={onUpdateConfig}
            onNotify={onNotify}
          />
        </>
      )}

      {(subView === 'all' || subView === 'mobile') && (
        <>
          {b4Extra?.available && (
            <div className="card">
              <div className="card-header">
                <h2 className="card-title">
                  Android box4（tproxy.conf）底层劫持模式与分应用控制
                  <span className="badge badge-purple mono">{b4Extra.tproxyConf?.split(/[/\\]/).pop() || 'tproxy.conf'}</span>
                </h2>
                <button className="btn btn-primary btn-sm" disabled={b4Busy} onClick={() => void handleSaveBox4Settings()}>
                  {b4Busy ? '保存中…' : '保存 tproxy.conf 设置'}
                </button>
              </div>
              <div className="muted">
                当 sing-box 使用 <span className="mono">ebpf-in</span> 或 <span className="mono">tun-in</span> 时，请将 <span className="mono">PROXY_MODE</span> 设为 <strong>3（Core 核心接管）</strong>，避免 <span className="mono">box.tproxy</span> 重复挂载 iptables <span className="mono">:1536</span> 规则。
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>劫持模式 (PROXY_MODE)</label>
                  <select className="select" value={b4Mode} onChange={(e) => setB4Mode(Number(e.target.value))}>
                    <option value={0}>0 — 自动 TPROXY（iptables mangle :1536）</option>
                    <option value={1}>1 — 强制 TPROXY</option>
                    <option value={2}>2 — REDIRECT（仅 TCP NAT 转发）</option>
                    <option value={3}>3 — Core 核心接管（ebpf-in / tun-in 专用，切前自动清旧链）</option>
                  </select>
                </div>
                <div className="field">
                  <label>分应用代理模式 (APP_PROXY_MODE)</label>
                  <select className="select" value={b4AppMode} onChange={(e) => setB4AppMode(e.target.value)}>
                    <option value="blacklist">blacklist（黑名单绕过）</option>
                    <option value="whitelist">whitelist（仅代理白名单应用）</option>
                  </select>
                </div>
              </div>
              <div className="grid-2">
                <div className="switch-row">
                  <div><strong>PROXY_IPV6</strong><div className="muted">TPROXY 模式下接管 IPv6</div></div>
                  <label className="toggle"><input type="checkbox" checked={b4Ipv6} onChange={(e) => setB4Ipv6(e.target.checked)} /><span className="toggle-slider" /></label>
                </div>
                <div className="switch-row">
                  <div><strong>BLOCK_QUIC</strong><div className="muted">iptables 层拦截 UDP 443 QUIC</div></div>
                  <label className="toggle"><input type="checkbox" checked={b4BlockQuic} onChange={(e) => setB4BlockQuic(e.target.checked)} /><span className="toggle-slider" /></label>
                </div>
                <div className="switch-row">
                  <div><strong>APP_PROXY_ENABLE</strong><div className="muted">启用 iptables 分应用黑白名单</div></div>
                  <label className="toggle"><input type="checkbox" checked={b4AppEnable} onChange={(e) => setB4AppEnable(e.target.checked)} /><span className="toggle-slider" /></label>
                </div>
                <div className="switch-row">
                  <div><strong>PERFORMANCE_MODE</strong><div className="muted">box4 高性能转发开关</div></div>
                  <label className="toggle"><input type="checkbox" checked={b4Perf} onChange={(e) => setB4Perf(e.target.checked)} /><span className="toggle-slider" /></label>
                </div>
              </div>
              {b4AppEnable && (
                <div className="grid-2">
                  <div className="field">
                    <label>绕过应用包名列表 (BYPASS_APPS_LIST，空格分隔)</label>
                    <input className="input mono" value={b4BypassApps} onChange={(e) => setB4BypassApps(e.target.value)} placeholder="com.eg.android.AlipayGphone ..." />
                  </div>
                  <div className="field">
                    <label>仅代理应用包名列表 (PROXY_APPS_LIST，空格分隔)</label>
                    <input className="input mono" value={b4ProxyApps} onChange={(e) => setB4ProxyApps(e.target.value)} placeholder="com.google.android.youtube ..." />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                Windows 游戏反作弊护盾 & 直连域名同步
                <span className={`badge ${analysis.antiCheatSafe ? 'badge-emerald' : 'badge-amber'}`}>
                  {analysis.antiCheatSafe ? '安全' : '存在风险'}
                </span>
              </h2>
              {!analysis.antiCheatSafe && (
                <button
                  className="btn btn-sm btn-amber"
                  onClick={() => { onUpdateConfig(applyAntiCheatShield(rawConfig)); onNotify('已锁定 strict_route=false 与 find_process=false'); }}
                >
                  一键开启保护
                </button>
              )}
            </div>

            <div className="grid-2">
              <div className="switch-row">
                <div>
                  <strong>route.find_process</strong>
                  <div className="muted">桌面端建议关闭防反作弊扫描；Android Root 开启可查看分应用流量</div>
                </div>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={Boolean(cfg.route?.find_process)}
                    onChange={(e) => setPath(['route', 'find_process'], e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </div>
              {tunIdx !== -1 && (
                <div className="switch-row">
                  <div>
                    <strong>tun.strict_route</strong>
                    <div className="muted">建议关闭，避免 WFP 防火墙与反作弊驱动对抗</div>
                  </div>
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(inbounds[tunIdx]?.strict_route)}
                      onChange={(e) => setPath(['inbounds', tunIdx, 'strict_route'], e.target.checked)}
                    />
                    <span className="toggle-slider" />
                  </label>
                </div>
              )}
            </div>

            {(gameDomainsInfo.dnsIdx !== -1 || gameDomainsInfo.routeIdx !== -1) && (
              <div className="stat-box">
                <span className="stat-label">
                  游戏/CDN 直连域名组（同步维护 dns.rules[{gameDomainsInfo.dnsIndices.map((i) => `#${i + 1}`).join(',')}] 与 route.rules[{gameDomainsInfo.routeIndices.map((i) => `#${i + 1}`).join(',')}]）
                </span>
                <div className="row">
                  <input
                    className="input mono flex-1"
                    placeholder="新增直连游戏域名后缀，例如 riotgames.com"
                    value={newGameDomain}
                    onChange={(e) => setNewGameDomain(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleAddGameDomain(); }}
                  />
                  <button className="btn btn-primary btn-sm" onClick={handleAddGameDomain}>多处同步添加</button>
                </div>
                <div className="chip-list">
                  {gameDomainsInfo.domains.map((d) => (
                    <span key={d} className="chip mono">
                      {d}
                      <button onClick={() => handleRemoveGameDomain(d)}>×</button>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          <TailscaleCard
            bridge={bridge}
            workDir={env?.workDir}
            activeBox4={activeBox4}
            rawConfig={rawConfig}
            parsed={cfg}
            onUpdateConfig={onUpdateConfig}
            onNotify={onNotify}
          />
        </>
      )}

      {(subView === 'all' || subView === 'system') && (
        <SystemServicesCard
          rawConfig={rawConfig}
          analysis={analysis}
          onUpdateConfig={onUpdateConfig}
          onNotify={onNotify}
        />
      )}

      {(subView === 'all' || subView === 'tree') && (
        <JsonTreeCard rawConfig={rawConfig} parsed={analysis.parsed} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />
      )}
    </>
  );
};
