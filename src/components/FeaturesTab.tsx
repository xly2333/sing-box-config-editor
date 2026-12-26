import React, { useMemo, useState } from 'react';
import { Braces, Cpu, LayoutGrid, Network, Smartphone, X } from 'lucide-react';
import { FeaturesBox4 } from './featuresBox4';
import { isRecord } from '../core/analyzerHelpers';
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
import type { Box4ConfigInfo, ConfigAnalysis, EnvInfo, PlatformBridge } from '../core/types';

type FeaturesSubView = 'all' | 'network' | 'mobile' | 'system' | 'tree';

interface Props {
  bridge?: PlatformBridge;
  expectedWorkDir?: string;
  workspaceEpoch?: number;
  rawConfig: string;
  env: EnvInfo | null;
  activeBox4: Box4ConfigInfo | null;
  analysis: ConfigAnalysis;
  onRefreshEnv: () => Promise<void>;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const FeaturesTab: React.FC<Props> = (props) => (
  <FeatureWorkspace key={JSON.stringify([props.workspaceEpoch, props.expectedWorkDir, props.env?.workDir])} {...props} />
);

const FeatureWorkspace: React.FC<Props> = ({
  expectedWorkDir,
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
  const cfg = isRecord(analysis.parsed) ? analysis.parsed : {};
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const tunIdx = inbounds.findIndex((i) => i?.type === 'tun');

  const gameDomainsInfo = useMemo(() => extractGameDomains(cfg), [cfg]);
  const [newGameDomain, setNewGameDomain] = useState('');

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
        <button aria-pressed={subView === 'all'} className={`subnav-pill ${subView === 'all' ? 'active' : ''}`} onClick={() => setSubView('all')}>
          <LayoutGrid className="ico-sm" strokeWidth={1.75} />
          全部
        </button>
        <button aria-pressed={subView === 'network'} className={`subnav-pill ${subView === 'network' ? 'active' : ''}`} onClick={() => setSubView('network')}>
          <Network className="ico-sm" strokeWidth={1.75} />
          IPv6 与入站 ({inbounds.length})
        </button>
        <button aria-pressed={subView === 'mobile'} className={`subnav-pill ${subView === 'mobile' ? 'active' : ''}`} onClick={() => setSubView('mobile')}>
          <Smartphone className="ico-sm" strokeWidth={1.75} />
          Box4 / Tailscale / 反作弊
        </button>
        <button aria-pressed={subView === 'system'} className={`subnav-pill ${subView === 'system' ? 'active' : ''}`} onClick={() => setSubView('system')}>
          <Cpu className="ico-sm" strokeWidth={1.75} />
          核心与服务
        </button>
        <button aria-pressed={subView === 'tree'} className={`subnav-pill ${subView === 'tree' ? 'active' : ''}`} onClick={() => setSubView('tree')}>
          <Braces className="ico-sm" strokeWidth={1.75} />
          JSONC 树
        </button>
      </div>

      {(subView === 'all' || subView === 'network') && (
        <>
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">IPv6 策略一键联动</h2>
              {!['direct-only', 'disabled', 'dual-stack'].includes(analysis.ipv6Mode) && <span className="badge badge-muted">当前：自定义</span>}
            </div>
            <div className="muted">
              无损适配单/双栈 <span className="mono">fakeip</span>、对象式 <span className="mono">domain_resolver</span>、<span className="mono">tun.address</span> 及游戏独立 AAAA 规则。
            </div>
            <div className="segmented" role="group" aria-label="IPv6">
              <button
                className={`${analysis.ipv6Mode === 'direct-only' ? 'active' : ''}`} aria-pressed={analysis.ipv6Mode === 'direct-only'}
                onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'direct-only')); onNotify('已切换为【仅直连双栈 · 代理禁 v6】'); }}
              >
                仅直连双栈 · 代理禁 v6（推荐）
              </button>
              <button
                className={`${analysis.ipv6Mode === 'disabled' ? 'active' : ''}`} aria-pressed={analysis.ipv6Mode === 'disabled'}
                onClick={() => { onUpdateConfig(applyIpv6Mode(rawConfig, 'disabled')); onNotify('已切换为【纯 IPv4（自动清理 FakeIP v6）】'); }}
              >
                纯 IPv4（禁用 IPv6）
              </button>
              <button
                className={`${analysis.ipv6Mode === 'dual-stack' ? 'active' : ''}`} aria-pressed={analysis.ipv6Mode === 'dual-stack'}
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

      <FeaturesBox4
        visible={subView === 'all' || subView === 'mobile'}
        bridge={bridge}
        box4={env?.box4}
        workDir={expectedWorkDir ?? env?.workDir}
        onRefreshEnv={onRefreshEnv}
        onNotify={onNotify}
      />

      {(subView === 'all' || subView === 'mobile') && (
        <>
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
                  className="btn btn-sm"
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
                  <input aria-label="进程查找 route.find_process"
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
                    <input aria-label="严格路由 tun.strict_route"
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
                  <input aria-label="新增游戏直连域名后缀"
                    className="input mono flex-1"
                    placeholder="新增直连游戏域名后缀，例如 riotgames.com"
                    value={newGameDomain}
                    onChange={(e) => setNewGameDomain(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleAddGameDomain(); }}
                  />
                  <button className="btn btn-sm" onClick={handleAddGameDomain}>多处同步添加</button>
                </div>
                <div className="chip-list">
                  {gameDomainsInfo.domains.filter(d => typeof d === 'string').map((d, index) => (
                    <span key={index} className="chip mono">
                      {d}
                      <button aria-label={'移除 ' + d} onClick={() => handleRemoveGameDomain(d)}><X className="ico-sm" strokeWidth={1.75} /></button>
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
