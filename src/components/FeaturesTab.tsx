import React, { useMemo, useState } from 'react';
import { patchJsonc } from '../core/jsonc';
import {
  applyAntiCheatShield,
  applyIpv6Mode,
  extractGameDomains,
  switchPlatformInbounds,
  syncBox4Inbound,
  syncGameDomains
} from '../core/presets';
import { TailscaleCard } from './TailscaleCard';
import type { ConfigAnalysis, EnvInfo, PlatformBridge } from '../core/types';

interface Props {
  bridge?: PlatformBridge;
  rawConfig: string;
  env: EnvInfo | null;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const FeaturesTab: React.FC<Props> = ({ bridge, rawConfig, env, analysis, onUpdateConfig, onNotify }) => {
  const cfg = analysis.parsed || {};
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');
  const mixedIdx = inbounds.findIndex((i) => i?.type === 'mixed');
  const tproxyIdx = inbounds.findIndex((i) => i?.type === 'tproxy');
  const nativeApiIdx = Array.isArray(cfg.services) ? cfg.services.findIndex((s: any) => s?.type === 'api') : -1;

  const gameDomainsInfo = useMemo(() => extractGameDomains(cfg), [cfg]);
  const [newGameDomain, setNewGameDomain] = useState('');
  const [tproxyPortInput, setTproxyPortInput] = useState<number>(env?.box4?.tproxyPort || inbounds[tproxyIdx]?.listen_port || 9898);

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
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">IPv6 策略一键联动</h2>
          <span className="badge badge-sky">
            当前：{analysis.ipv6Mode === 'direct-only' ? '仅直连双栈 · 代理禁 v6' : analysis.ipv6Mode === 'disabled' ? '纯 IPv4' : analysis.ipv6Mode === 'dual-stack' ? '全双栈' : '自定义'}
          </span>
        </div>
        <div className="muted">
          一键同步修改 <span className="mono">dns.strategy</span>、<span className="mono">tun.address</span> 以及 DNS / Route 的 <span className="mono">AAAA</span> 与 <span className="mono">ip_version: 6</span> 规则，保留原有注释。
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
            onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'disabled')); onNotify('已切换为【纯 IPv4】'); }}
          >
            纯 IPv4（禁用 IPv6）
          </button>
          <button
            className={`btn ${analysis.ipv6Mode === 'dual-stack' ? 'btn-primary' : ''}`}
            onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'dual-stack')); onNotify('已切换为【全双栈】'); }}
          >
            全双栈（节点支持 IPv6 时用）
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">多端入站模式切换（Windows TUN ↔ Android box4magisk）</h2>
          <span className="badge badge-purple">
            当前入站：{inbounds.map((i) => `${i.type}:${i.listen_port || i.mtu || ''}`).join(' + ') || '无'}
          </span>
        </div>
        <div className="muted">
          让你把电脑上调好的分流/订阅配置一键转为手机 box4magisk 透明代理配置，或反向切回 Windows TUN。
        </div>
        <div className="row">
          {env?.box4 && (
            <button
              className="btn btn-emerald"
              onClick={() => { onUpdateConfig(syncBox4Inbound(rawConfig, env.box4!)); onNotify('已按 box4magisk 配置对齐入站与端口'); }}
            >
              按 box.config 自动对齐 ({env.box4.proxyMethod}:{env.box4.tproxyPort || env.box4.redirPort || env.box4.tunDevice})
            </button>
          )}
          <div className="row">
            <input
              type="number"
              className="input mono"
              style={{ width: 96 }}
              value={tproxyPortInput}
              onChange={(e) => setTproxyPortInput(Number(e.target.value))}
              title="box4magisk tproxy_port"
            />
            <button
              className="btn"
              onClick={() => { onUpdateConfig(switchPlatformInbounds(rawConfig, 'box4-tproxy', tproxyPortInput)); onNotify(`已切换为 Android box4magisk TPROXY (:${tproxyPortInput}) 入站`); }}
            >
              切为 Android TPROXY 入站
            </button>
          </div>
          <button
            className="btn"
            onClick={() => { onUpdateConfig(switchPlatformInbounds(rawConfig, 'windows-tun')); onNotify('已切换为 Windows TUN + Mixed 入站（含反作弊保护）'); }}
          >
            切为 Windows TUN 入站
          </button>
        </div>
      </div>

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
              <div className="muted">建议关闭，避免高频 OpenProcess 触发反作弊卡顿</div>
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
                <div className="muted">建议关闭，避免 WFP 防火墙与反作弊内核对抗</div>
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
          <div className="stat-box" style={{ gap: 8 }}>
            <span className="stat-label">
              游戏/CDN 直连域名组（同步维护 dns.rules[#{gameDomainsInfo.dnsIdx + 1}] 与 route.rules[#{gameDomainsInfo.routeIdx + 1}]）
            </span>
            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1 }}
                placeholder="新增直连游戏域名后缀，例如 riotgames.com"
                value={newGameDomain}
                onChange={(e) => setNewGameDomain(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleAddGameDomain(); }}
              />
              <button className="btn btn-primary btn-sm" onClick={handleAddGameDomain}>双处同步添加</button>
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

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">sing-box 1.14 / 1.15-xireiki 核心参数</h2>
        </div>

        <div className="grid-2">
          <div className="switch-row">
            <div>
              <strong>urltest_unified_delay</strong>
              <div className="muted">URLTest 与单节点统一测速延迟算法</div>
            </div>
            <label className="toggle">
              <input
                type="checkbox"
                checked={Boolean(cfg.experimental?.urltest_unified_delay)}
                onChange={(e) => setPath(['experimental', 'urltest_unified_delay'], e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div className="switch-row">
            <div>
              <strong>DNS 乐观缓存 (dns.optimistic)</strong>
              <div className="muted">命中过期记录立即返回并后台刷新</div>
            </div>
            <label className="toggle">
              <input
                type="checkbox"
                checked={Boolean(cfg.dns?.optimistic?.enabled)}
                onChange={(e) => setPath(['dns', 'optimistic', 'enabled'], e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div className="switch-row">
            <div>
              <strong>cache_file.store_dns</strong>
              <div className="muted">1.14 持久化 DNS 缓存到 cache.db</div>
            </div>
            <label className="toggle">
              <input
                type="checkbox"
                checked={Boolean(cfg.experimental?.cache_file?.store_dns)}
                onChange={(e) => setPath(['experimental', 'cache_file', 'store_dns'], e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div className="switch-row">
            <div>
              <strong>cache_file.store_fakeip</strong>
              <div className="muted">持久化 FakeIP 映射表</div>
            </div>
            <label className="toggle">
              <input
                type="checkbox"
                checked={Boolean(cfg.experimental?.cache_file?.store_fakeip)}
                onChange={(e) => setPath(['experimental', 'cache_file', 'store_fakeip'], e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
          </div>
        </div>

        <div className="grid-3">
          <div className="field">
            <label>日志级别 (log.level)</label>
            <select className="select" value={cfg.log?.level || 'error'} onChange={(e) => setPath(['log', 'level'], e.target.value)}>
              {['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label>内存上限 (debug.memory_limit)</label>
            <input
              className="input mono"
              value={cfg.experimental?.debug?.memory_limit || ''}
              placeholder="400MB"
              onChange={(e) => setPath(['experimental', 'debug', 'memory_limit'], e.target.value)}
            />
          </div>
          <div className="field">
            <label>DNS 缓存容量 (cache_capacity)</label>
            <input
              type="number"
              className="input mono"
              value={cfg.dns?.cache_capacity ?? 16384}
              onChange={(e) => setPath(['dns', 'cache_capacity'], Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label>Clash API 监听地址</label>
            <input
              className="input mono"
              value={cfg.experimental?.clash_api?.external_controller || ''}
              onChange={(e) => setPath(['experimental', 'clash_api', 'external_controller'], e.target.value)}
            />
          </div>
          <div className="field">
            <label>Clash 默认模式 (含自定义模式)</label>
            <select
              className="select"
              value={cfg.experimental?.clash_api?.default_mode || 'Rule'}
              onChange={(e) => setPath(['experimental', 'clash_api', 'default_mode'], e.target.value)}
            >
              {analysis.clashModes.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {nativeApiIdx !== -1 && (
            <div className="field">
              <label>1.14 原生 API 面板端口</label>
              <input
                type="number"
                className="input mono"
                value={cfg.services[nativeApiIdx]?.listen_port ?? 9999}
                onChange={(e) => setPath(['services', nativeApiIdx, 'listen_port'], Number(e.target.value))}
              />
            </div>
          )}
          {tunIdx !== -1 && (
            <div className="field">
              <label>TUN MTU</label>
              <input
                type="number"
                className="input mono"
                value={inbounds[tunIdx]?.mtu ?? 1400}
                onChange={(e) => setPath(['inbounds', tunIdx, 'mtu'], Number(e.target.value))}
              />
            </div>
          )}
          {mixedIdx !== -1 && (
            <div className="field">
              <label>Mixed 本地代理端口</label>
              <input
                type="number"
                className="input mono"
                value={inbounds[mixedIdx]?.listen_port ?? 7080}
                onChange={(e) => setPath(['inbounds', mixedIdx, 'listen_port'], Number(e.target.value))}
              />
            </div>
          )}
        </div>
      </div>
      <TailscaleCard bridge={bridge} rawConfig={rawConfig} parsed={cfg} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />
    </>
  );
};
