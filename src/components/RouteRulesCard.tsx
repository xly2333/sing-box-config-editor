import { isRecord } from '../core/analyzerHelpers';
import { useRuleFilter, validPort, validRange } from './rulesInputs';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { addRouteRuleToConfig, moveRouteRuleInConfig, removeRouteRuleFromConfig } from '../core/configOps';
import type { ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

const KEYS: Array<[string, string]> = [
  ['domain_suffix', '域名后缀 (domain_suffix)'],
  ['domain', '完整域名 (domain)'],
  ['domain_keyword', '域名关键词 (domain_keyword)'],
  ['domain_regex', '域名正则 (domain_regex)'],
  ['ip_cidr', 'IP CIDR (ip_cidr)'],
  ['rule_set', '规则集 (rule_set)'],
  ['package_name', 'Android 包名 (package_name)'],
  ['process_name', '桌面进程名 (process_name)'],
  ['port', '目标端口 (port)'],
  ['port_range', '端口范围 (port_range)'],
  ['protocol', '嗅探协议 (protocol: quic/dns/ntp)'],
  ['clash_mode', 'Clash 模式 (clash_mode)']
];

const PROTO_PRESETS = ['quic', 'dns', 'ntp', 'icmp', 'bittorrent', 'ssh', 'tls', 'http'];

function descRule(r: any): string {
  const ks = Object.keys(r || {}).filter((k) => k !== 'outbound' && k !== 'action' && k !== 'method');
  return ks.map((k) => {
    const v = r[k];
    return Array.isArray(v) ? `${k}=[${v.slice(0, 3).join(', ')}${v.length > 3 ? ` +${v.length - 3}` : ''}]` : `${k}=${JSON.stringify(v)}`;
  }).join(' · ') || '（无条件）';
}

export const RouteRulesCard: React.FC<Props> = ({ rawConfig, analysis, onUpdateConfig, onNotify }) => {
  const rules: any[] = Array.isArray(analysis.parsed?.route?.rules) ? analysis.parsed.route.rules : [];
  const targets: string[] = [
    ...(Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds.map((o: any) => o?.tag).filter((t: unknown) => typeof t === 'string') : []),
    ...(Array.isArray(analysis.parsed?.endpoints) ? analysis.parsed.endpoints.map((e: any) => e?.tag).filter((t: unknown) => typeof t === 'string') : [])
  ];
  const [mKey, setMKey] = useState('domain_suffix');
  const [mVal, setMVal] = useState('');
  const [netFilter, setNetFilter] = useState<'' | 'tcp' | 'udp'>('');
  const [target, setTarget] = useState(targets[0] || 'direct');
  const validTargets = new Set([...targets, '__reject__', '__drop__', '__hijack_dns__']);
  const effectiveTarget = validTargets.has(target) ? target : (targets[0] || '__reject__');
  const [atTop, setAtTop] = useState(true);
  const [filterKw, setFilterKw] = useRuleFilter(rules.length);
  const [all, setAll] = useState(false);

  const ruleSetTags = useMemo(() => analysis.expandedRuleSets.map((r) => r.tag), [analysis.expandedRuleSets]);

  const add = () => {
    const sep = mKey === 'domain_regex' ? /[\r\n]+/ : /[\r\n,;\s]+/;
    const vals = mVal.split(sep).map((s) => s.trim()).filter(Boolean);
    if (!vals.length) {
      onNotify('请输入匹配值', false);
      return;
    }

    const rule: Record<string, any> = {};
    if (mKey === 'port') {
      const bad = vals.find(v => !validPort(v));
      if (bad) return onNotify(`端口「${bad}」无效，请输入 1–65535 的整数，整批未添加`, false);
      rule.port = vals.map(Number);
    } else if (mKey === 'port_range') {
      const bad = vals.find(v => !validRange(v));
      if (bad) return onNotify(`端口范围「${bad}」无效，请按 80:443 的格式填写`, false);
      rule.port_range = vals;
    } else if (mKey === 'clash_mode') {
      rule.clash_mode = vals[0];
    } else {
      rule[mKey] = vals;
    }

    if (netFilter) {
      rule.network = netFilter;
    }

    if (effectiveTarget === '__reject__') {
      rule.action = 'reject';
    } else if (effectiveTarget === '__drop__') {
      rule.action = 'reject';
      rule.method = 'drop';
    } else if (effectiveTarget === '__hijack_dns__') {
      rule.action = 'hijack-dns';
    } else {
      rule.outbound = effectiveTarget;
    }

    const di = rules.findIndex((r) => r?.clash_mode === 'Direct');
    const pos = atTop ? Math.min(di >= 0 ? di + 1 : 1, rules.length) : rules.length;
    onUpdateConfig(addRouteRuleToConfig(rawConfig, rule, pos));
    setMVal('');
    onNotify(`已插入主路由规则 #${pos + 1}`);
  };

  const indexedList = useMemo(() => {
    const full = rules.map((r, i) => ({ r, i }));
    const kw = filterKw.trim().toLowerCase();
    if (!kw) return all ? full : full.slice(0, 14);
    return full.filter(({ r }) => JSON.stringify(r).toLowerCase().includes(kw));
  }, [rules, filterKw, all]);

  const section = analysis.parsed?.route;
  if (section !== undefined && (!isRecord(section) || (section.rules !== undefined && !Array.isArray(section.rules)))) {
    return <div className="card" role="alert">route 规则结构无效，请先在源码中修复。</div>;
  }

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          主路由规则编排（route.rules）
          <span className="badge badge-sky">{rules.length} 条</span>
        </h2>
        <div className="row">
          {rules.length > 8 && (
            <input aria-label="筛选路由规则"
              className="input mono"
              style={{ width: 175, padding: '4px 9px' }}
              placeholder="筛选路由规则…"
              value={filterKw}
              onChange={(e) => setFilterKw(e.target.value)}
            />
          )}
          {rules.length > 14 && !filterKw.trim() && (
            <button className="btn btn-sm" onClick={() => setAll((v) => !v)}>
              {all ? '收起' : `展开全部 ${rules.length} 条`}
            </button>
          )}
        </div>
      </div>

      <div className="sub-card">
        <div className="grid-3">
          <div className="field">
            <label>匹配字段</label>
            <select aria-label="路由匹配字段" className="select" value={mKey} onChange={(e) => setMKey(e.target.value)}>
              {KEYS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label>目标出站 / 动作</label>
            <select aria-label="目标出站" className="select" value={effectiveTarget} onChange={(e) => setTarget(e.target.value)}>
              {targets.map((t) => <option key={t} value={t}>→ {t}</option>)}
              <option value="__reject__">action: reject（标准拒绝）</option>
              <option value="__drop__">action: reject + drop（静默丢包）</option>
              <option value="__hijack_dns__">action: hijack-dns（DNS 劫持）</option>
            </select>
          </div>
          <div className="field">
            <label>传输层 & 插入位置</label>
            <div className="row">
              <select aria-label="网络类型" className="select" style={{ flex: 1 }} value={netFilter} onChange={(e) => setNetFilter(e.target.value as any)}>
                <option value="">TCP+UDP</option>
                <option value="tcp">仅 TCP</option>
                <option value="udp">仅 UDP</option>
              </select>
              <select aria-label="路由规则插入位置" className="select" style={{ flex: 1 }} value={atTop ? 'top' : 'end'} onChange={(e) => setAtTop(e.target.value === 'top')}>
                <option value="top">靠前插入</option>
                <option value="end">末尾追加</option>
              </select>
            </div>
          </div>
        </div>

        {mKey === 'rule_set' && ruleSetTags.length > 0 && (
          <div className="chip-list">
            {ruleSetTags.map((tag) => (
              <button key={tag} type="button" className="btn btn-xs mono" onClick={() => setMVal((prev) => (prev ? `${prev}, ${tag}` : tag))}>
                + {tag}
              </button>
            ))}
          </div>
        )}
        {mKey === 'protocol' && (
          <div className="chip-list">
            {PROTO_PRESETS.map((pr) => (
              <button key={pr} type="button" className="btn btn-xs mono" onClick={() => setMVal((prev) => (prev ? `${prev}, ${pr}` : pr))}>
                + {pr}
              </button>
            ))}
          </div>
        )}

        <div className="row">
          <input aria-label="路由匹配值"
            className="input mono"
            style={{ flex: 1 }}
            placeholder={mKey === 'port' ? '如: 41641, 3478' : mKey === 'package_name' ? '如: com.miHoYo.Yuanshen' : '逗号分隔（如 openai.com, claude.ai）'}
            value={mVal}
            onChange={(e) => setMVal(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
          />
          <button className="btn btn-sm" onClick={add}><Plus className="ico-sm" strokeWidth={1.75} />添加规则</button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {indexedList.map(({ r, i }) => (
          <div key={i} className="rule-row">
            <div style={{ minWidth: 0, flex: 1 }}>
              <span className="badge badge-muted mono">#{i + 1}</span>{' '}
              <span className={`badge ${r?.action === 'reject' ? 'badge-rose' : r?.outbound ? 'badge-emerald' : 'badge-purple'}`}>
                {r?.outbound ? `→ ${r.outbound}` : `action: ${r?.action || 'route'}${r?.method ? `(${r.method})` : ''}`}
              </span>{' '}
              <span className="mono muted" style={{ wordBreak: 'break-all' }}>{descRule(r)}</span>
            </div>
            <div className="row">
              <button className="btn btn-xs" disabled={i === 0} onClick={() => onUpdateConfig(moveRouteRuleInConfig(rawConfig, i, i - 1))} title="上移"><ArrowUp className="ico-sm" strokeWidth={1.75} /></button>
              <button className="btn btn-xs" disabled={i === rules.length - 1} onClick={() => onUpdateConfig(moveRouteRuleInConfig(rawConfig, i, i + 1))} title="下移"><ArrowDown className="ico-sm" strokeWidth={1.75} /></button>
              <button className="btn btn-xs" onClick={() => onUpdateConfig(removeRouteRuleFromConfig(rawConfig, i))}>删除</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
