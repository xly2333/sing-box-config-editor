import React from 'react';
import { ArrowDownToLine, GitBranch, Layers, Radio, Server, Split } from 'lucide-react';
import type { ConfigAnalysis } from '../core/types';

type NavTab = 'overview' | 'rules' | 'providers' | 'features' | 'code';

interface Props {
  analysis: ConfigAnalysis;
  onNavigate: (tab: NavTab) => void;
}

export const TopologyCard: React.FC<Props> = ({ analysis, onNavigate }) => {
  const cfg = analysis.parsed;
  if (!cfg) return null;

  const label = (value: unknown, fallback = '未知') =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
  const inbounds: any[] = Array.isArray(cfg.inbounds) ? cfg.inbounds : [];
  const dnsServers: any[] = Array.isArray(cfg.dns?.servers) ? cfg.dns.servers : [];
  const dnsRules: any[] = Array.isArray(cfg.dns?.rules) ? cfg.dns.rules : [];
  const routeRules: any[] = Array.isArray(cfg.route?.rules) ? cfg.route.rules : [];
  const outbounds: any[] = Array.isArray(cfg.outbounds) ? cfg.outbounds : [];
  const endpoints: any[] = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const groups = outbounds.filter((o) => o?.type === 'selector' || o?.type === 'urltest');
  const hasFakeIp = dnsServers.some((s) => s?.type === 'fakeip') || Boolean(cfg.dns?.fakeip?.enabled);
  const hasSniff = routeRules.some((r) => r?.action === 'sniff') || inbounds.some((i) => i?.sniff);

  const stages: Array<{
    key: string;
    title: string;
    Icon: React.FC<{ className?: string; strokeWidth?: number }>;
    badge: string;
    badgeCls: string;
    items: string[];
    targetTab: NavTab;
  }> = [
    {
      key: 'inbounds',
      title: '入站接管',
      Icon: ArrowDownToLine,
      badge: `${inbounds.length} 个`,
      badgeCls: 'badge-muted',
      items: inbounds.slice(0, 4).map((i) => `${label(i?.type)}${i?.listen_port ? `:${label(i.listen_port)}` : ''}`),
      targetTab: 'features'
    },
    {
      key: 'dns',
      title: '嗅探与 DNS',
      Icon: Radio,
      badge: hasFakeIp ? 'FakeIP' : `${dnsServers.length} 服务`,
      badgeCls: hasFakeIp ? 'badge-emerald' : 'badge-muted',
      items: [
        hasSniff ? 'sniff 嗅探' : '无嗅探',
        `${dnsRules.length} 条 DNS 规则`,
        `策略: ${label(cfg.dns?.strategy, '默认')}`
      ],
      targetTab: 'rules'
    },
    {
      key: 'route',
      title: '路由分流',
      Icon: Split,
      badge: `${routeRules.length} 条`,
      badgeCls: 'badge-muted',
      items: [
        `${analysis.expandedRuleSets.length} 个规则集`,
        `兜底: ${label(cfg.route?.final, '默认')}`
      ],
      targetTab: 'rules'
    },
    {
      key: 'groups',
      title: '策略组',
      Icon: Layers,
      badge: `${groups.length} 组`,
      badgeCls: 'badge-muted',
      items: groups.slice(0, 4).map((g) => `${label(g.tag)} (${g.type === 'urltest' ? '自动' : '手动'})`),
      targetTab: 'providers'
    },
    {
      key: 'outbounds',
      title: '出口与端点',
      Icon: Server,
      badge: `${analysis.providerTags.length} 订阅 · ${analysis.inlineNodes.length} 内联`,
      badgeCls: 'badge-muted',
      items: [
        ...analysis.providerTags.map((p) => `Provider: ${p}`),
        ...(analysis.inlineNodes.length ? [`直写节点 ×${analysis.inlineNodes.length}`] : []),
        ...endpoints.map((e) => `${label(e?.type)}: ${label(e?.tag)}`)
      ].slice(0, 4),
      targetTab: 'providers'
    }
  ];

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <GitBranch className="ico" strokeWidth={1.75} />
          流量处理链路
        </h2>
        <span className="muted">点击任意阶段前往编辑</span>
      </div>
      <div className="topology-grid">
        {stages.map(({ key, title, Icon, badge, badgeCls, items, targetTab }) => (
          <div
            key={key}
            role="button"
            tabIndex={0}
            className="stat-box topology-stage"
            onClick={() => onNavigate(targetTab)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onNavigate(targetTab);
              }
            }}
            title={`跳转到「${title}」`}
          >
            <div className="row-between">
              <strong className="stat-value row">
                <Icon className="ico-sm" strokeWidth={1.75} />
                {title}
              </strong>
              <span className={`badge ${badgeCls}`}>{badge}</span>
            </div>
            <div className="chip-list">
              {items.length > 0 ? (
                items.map((it, idx) => (
                  <span key={idx} className="badge badge-muted">
                    {it}
                  </span>
                ))
              ) : (
                <span className="muted">未配置</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
