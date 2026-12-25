import { Plus } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { addDnsRuleToConfig, moveDnsRuleInConfig, removeDnsRuleFromConfig } from '../core/configOps';
import { insertJsoncArrayItem, patchJsonc } from '../core/jsonc';
import type { ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

const DNS_MATCH_KEYS: Array<[string, string]> = [
  ['domain_suffix', '域名后缀 (domain_suffix)'],
  ['domain', '完整域名 (domain)'],
  ['domain_keyword', '域名关键词 (domain_keyword)'],
  ['domain_regex', '域名正则 (domain_regex)'],
  ['rule_set', '规则集 (rule_set)'],
  ['query_type', '查询记录类型 (A / AAAA / HTTPS)'],
  ['clash_mode', 'Clash 模式 (clash_mode)']
];

function summarizeDnsRule(r: any): string {
  const skip = new Set(['server', 'action', 'rcode', 'method']);
  const ks = Object.keys(r || {}).filter((k) => !skip.has(k));
  return (
    ks
      .map((k) => {
        const v = r[k];
        if (Array.isArray(v)) {
          return `${k}=[${v.slice(0, 3).join(', ')}${v.length > 3 ? ` +${v.length - 3}` : ''}]`;
        }
        return `${k}=${JSON.stringify(v)}`;
      })
      .join(' · ') || '（无条件兜底）'
  );
}

export const DnsRulesCard: React.FC<Props> = ({ rawConfig, analysis, onUpdateConfig, onNotify }) => {
  const dnsRules: any[] = Array.isArray(analysis.parsed?.dns?.rules) ? analysis.parsed.dns.rules : [];
  const dnsServers: any[] = Array.isArray(analysis.parsed?.dns?.servers) ? analysis.parsed.dns.servers : [];
  const serverTags = analysis.dnsServerTags;

  const [mKey, setMKey] = useState('domain_suffix');
  const [mVal, setMVal] = useState('');
  const [target, setTarget] = useState(serverTags[0] || 'fakeip');
  const validTargets = new Set([...serverTags, '__noerror__', '__reject__']);
  const effectiveTarget = validTargets.has(target) ? target : (serverTags[0] || '__noerror__');
  const [posMode, setPosMode] = useState<'before-cn' | 'top' | 'before-final'>('before-cn');
  const [filterKw, setFilterKw] = useState('');
  const [showAll, setShowAll] = useState(false);

  // Static hosts server editor
  const hostsIdx = useMemo(() => dnsServers.findIndex((s) => s?.type === 'hosts'), [dnsServers]);
  const hostsEntries = useMemo(() => {
    if (hostsIdx === -1) return [] as Array<[string, string[]]>;
    const pre = dnsServers[hostsIdx]?.predefined;
    if (!pre || typeof pre !== 'object') return [] as Array<[string, string[]]>;
    return Object.entries(pre).map(([k, v]): [string, string[]] => [k, Array.isArray(v) ? v.map(String) : [String(v)]]);
  }, [dnsServers, hostsIdx]);
  const [hostDom, setHostDom] = useState('');
  const [hostIps, setHostIps] = useState('');

  const ruleSetTags = useMemo(() => analysis.expandedRuleSets.map((r) => r.tag), [analysis.expandedRuleSets]);

  const handleAddDnsRule = () => {
    const sep = mKey === 'domain_regex' ? /[\r\n]+/ : /[\r\n,;\s]+/;
    const vals = mVal.split(sep).map((s) => s.trim()).filter(Boolean);
    if (vals.length === 0) {
      onNotify('请输入 DNS 规则匹配值', false);
      return;
    }
    const rule: Record<string, any> = {
      [mKey]: mKey === 'clash_mode' ? vals[0] : vals
    };
    if (effectiveTarget === '__reject__') {
      rule.action = 'reject';
    } else if (effectiveTarget === '__noerror__') {
      rule.action = 'predefined';
      rule.rcode = 'NOERROR';
    } else {
      rule.server = effectiveTarget;
    }

    let insertPos = dnsRules.length;
    if (posMode === 'top') {
      let p = 0;
      while (p < dnsRules.length && (dnsRules[p]?.action === 'reject' || dnsRules[p]?.action === 'predefined') && p < 4) p++;
      insertPos = p;
    } else if (posMode === 'before-cn') {
      const cnIdx = dnsRules.findIndex((r) => {
        const s = JSON.stringify(r);
        return s.includes('"cn"') || s.includes('".cn"');
      });
      if (cnIdx !== -1) insertPos = cnIdx;
      else {
        const uncondIdx = dnsRules.findIndex((r) => r && Object.keys(r).length === 1 && typeof r.server === 'string');
        insertPos = uncondIdx !== -1 ? uncondIdx : dnsRules.length;
      }
    } else {
      const uncondIdx = dnsRules.findIndex((r) => r && Object.keys(r).length === 1 && typeof r.server === 'string');
      insertPos = uncondIdx !== -1 ? uncondIdx : dnsRules.length;
    }

    onUpdateConfig(addDnsRuleToConfig(rawConfig, rule, insertPos));
    setMVal('');
    onNotify(`已插入 DNS 规则 #${insertPos + 1}`);
  };

  const handleInitHostsServer = () => {
    const nextSrv = {
      type: 'hosts',
      tag: 'hosts_fix',
      predefined: {
        'dns.alidns.com': ['223.5.5.5', '223.6.6.6']
      }
    };
    onUpdateConfig(insertJsoncArrayItem(rawConfig, ['dns', 'servers'], 0, nextSrv));
    onNotify('已在 dns.servers 顶部创建 hosts_fix 静态解析器');
  };

  const handleUpsertHostEntry = () => {
    if (hostsIdx === -1) return;
    const dom = hostDom.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    const ips = hostIps.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    if (!dom || ips.length === 0) {
      onNotify('请填写域名与至少一个 IP 地址', false);
      return;
    }
    onUpdateConfig(patchJsonc(rawConfig, ['dns', 'servers', hostsIdx, 'predefined', dom], ips));
    setHostDom('');
    setHostIps('');
    onNotify(`已写入静态 Hosts 映射：${dom} -> ${ips.join(', ')}`);
  };

  const handleRemoveHostEntry = (dom: string) => {
    if (hostsIdx === -1) return;
    onUpdateConfig(patchJsonc(rawConfig, ['dns', 'servers', hostsIdx, 'predefined', dom], undefined));
    onNotify(`已移除静态 Hosts 映射：${dom}`);
  };

  const indexedRules = useMemo(() => {
    const all = dnsRules.map((r, i) => ({ r, i }));
    const kw = filterKw.trim().toLowerCase();
    if (!kw) return showAll ? all : all.slice(0, 12);
    return all.filter(({ r }) => JSON.stringify(r).toLowerCase().includes(kw));
  }, [dnsRules, filterKw, showAll]);

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          DNS 规则编排 & 静态 Hosts（dns.rules）
          <span className="badge badge-emerald">{dnsRules.length} 条</span>
        </h2>
        <div className="row">
          {dnsRules.length > 8 && (
            <input
              className="input mono"
              style={{ width: 175, padding: '4px 9px' }}
              placeholder="筛选 DNS 规则…"
              value={filterKw}
              onChange={(e) => setFilterKw(e.target.value)}
            />
          )}
          {dnsRules.length > 12 && !filterKw.trim() && (
            <button className="btn btn-sm" onClick={() => setShowAll((v) => !v)}>
              {showAll ? '收起' : `展开全部 ${dnsRules.length} 条`}
            </button>
          )}
        </div>
      </div>

      <div className="sub-card">
        <div className="grid-3">
          <div className="field">
            <label>匹配字段</label>
            <select className="select" value={mKey} onChange={(e) => setMKey(e.target.value)}>
              {DNS_MATCH_KEYS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label>目标 DNS / 动作</label>
            <select className="select" value={effectiveTarget} onChange={(e) => setTarget(e.target.value)}>
              {serverTags.map((t) => <option key={t} value={t}>server → {t}</option>)}
              <option value="__noerror__">predefined → NOERROR（空响应/禁 AAAA）</option>
              <option value="__reject__">action → reject（拦截拒绝）</option>
            </select>
          </div>
          <div className="field">
            <label>插入位置</label>
            <select className="select" value={posMode} onChange={(e) => setPosMode(e.target.value as any)}>
              <option value="before-cn">cn 国内规则之前（防跨国折返）</option>
              <option value="top">靠前（顶部拦截规则后）</option>
              <option value="before-final">末尾（兜底规则前）</option>
            </select>
          </div>
        </div>

        {mKey === 'rule_set' && ruleSetTags.length > 0 && (
          <div className="chip-list">
            {ruleSetTags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="btn btn-xs mono"
                onClick={() => setMVal((prev) => (prev ? `${prev}, ${tag}` : tag))}
              >
                + {tag}
              </button>
            ))}
          </div>
        )}

        <div className="row">
          <input
            className="input mono"
            style={{ flex: 1 }}
            placeholder={mKey === 'query_type' ? '如: AAAA 或 HTTPS, SVCB' : mKey === 'rule_set' ? '如: proxy, gfw, domain-ai' : '逗号或空格分隔（如 googleapis.cn, xn--ngstr-lra8j.com）'}
            value={mVal}
            onChange={(e) => setMVal(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAddDnsRule(); }}
          />
          <button className="btn btn-sm" onClick={handleAddDnsRule}><Plus className="ico-sm" strokeWidth={1.75} />添加 DNS 规则</button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {indexedRules.map(({ r, i }) => {
          const label = r?.server
            ? `→ ${r.server}`
            : r?.action
              ? `action: ${r.action}${r.rcode ? `(${r.rcode})` : ''}`
              : '→ ?';
          const badgeCls = r?.action === 'reject' ? 'badge-rose' : r?.server ? 'badge-emerald' : 'badge-amber';
          return (
            <div key={i} className="rule-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <span className="badge badge-muted mono">#{i + 1}</span>{' '}
                <span className={`badge ${badgeCls}`}>{label}</span>{' '}
                <span className="mono muted" style={{ wordBreak: 'break-all' }}>{summarizeDnsRule(r)}</span>
              </div>
              <div className="row">
                <button className="btn btn-xs" disabled={i === 0} onClick={() => onUpdateConfig(moveDnsRuleInConfig(rawConfig, i, i - 1))}>↑</button>
                <button className="btn btn-xs" disabled={i === dnsRules.length - 1} onClick={() => onUpdateConfig(moveDnsRuleInConfig(rawConfig, i, i + 1))}>↓</button>
                <button className="btn btn-xs" onClick={() => onUpdateConfig(removeDnsRuleFromConfig(rawConfig, i))}>删</button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="sub-card" style={{ marginTop: 4 }}>
        <div className="row-between">
          <strong>静态 Hosts 映射（{hostsIdx !== -1 ? dnsServers[hostsIdx]?.tag || 'hosts' : '未创建'}）</strong>
          {hostsIdx === -1 && (
            <button className="btn btn-xs" onClick={handleInitHostsServer}><Plus className="ico-sm" strokeWidth={1.75} />创建 hosts_fix 服务</button>
          )}
        </div>
        {hostsIdx !== -1 && (
          <>
            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 160 }}
                placeholder="域名（如 dns.alidns.com / ntp1.aliyun.com）"
                value={hostDom}
                onChange={(e) => setHostDom(e.target.value)}
              />
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 160 }}
                placeholder="IP 列表（如 223.5.5.5, 223.6.6.6）"
                value={hostIps}
                onChange={(e) => setHostIps(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleUpsertHostEntry(); }}
              />
              <button className="btn btn-sm" onClick={handleUpsertHostEntry}>写入映射</button>
            </div>
            {hostsEntries.length > 0 && (
              <div className="chip-list" style={{ marginTop: 4 }}>
                {hostsEntries.map(([dom, ips]) => (
                  <span key={dom} className="chip mono">
                    <span>{dom} → {ips.slice(0, 2).join(', ')}{ips.length > 2 ? ` +${ips.length - 2}` : ''}</span>
                    <button title="删除" onClick={() => handleRemoveHostEntry(dom)}>×</button>
                  </span>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
