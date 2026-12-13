import React, { useState } from 'react';
import { addRouteRuleToConfig, moveRouteRuleInConfig, removeRouteRuleFromConfig } from '../core/configOps';
import type { ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

const KEYS: [string, string][] = [
  ['domain_suffix', '域名后缀'], ['domain', '完整域名'], ['domain_keyword', '关键词'],
  ['ip_cidr', 'IP CIDR'], ['rule_set', '规则集'], ['process_name', '进程名']
];

function descRule(r: any): string {
  const ks = Object.keys(r || {}).filter((k) => k !== 'outbound' && k !== 'action');
  return ks.map((k) => {
    const v = r[k];
    return Array.isArray(v) ? `${k}=[${v.slice(0, 3).join(', ')}${v.length > 3 ? ` +${v.length - 3}` : ''}]` : `${k}=${JSON.stringify(v)}`;
  }).join(' · ') || '（无条件）';
}

export const RouteRulesCard: React.FC<Props> = ({ rawConfig, analysis, onUpdateConfig, onNotify }) => {
  const rules: any[] = Array.isArray(analysis.parsed?.route?.rules) ? analysis.parsed.route.rules : [];
  const targets: string[] = [
    ...(Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds.map((o: any) => o?.tag).filter(Boolean) : []),
    ...(Array.isArray(analysis.parsed?.endpoints) ? analysis.parsed.endpoints.map((e: any) => e?.tag).filter(Boolean) : [])
  ];
  const [mKey, setMKey] = useState('domain_suffix');
  const [mVal, setMVal] = useState('');
  const [target, setTarget] = useState(targets[0] || 'direct');
  const [atTop, setAtTop] = useState(true);
  const [all, setAll] = useState(false);

  const add = () => {
    const vals = mVal.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    if (!vals.length) { onNotify('请输入匹配值', false); return; }
    const rule: Record<string, any> = { [mKey]: vals };
    if (target === '__reject__') rule.action = 'reject'; else rule.outbound = target;
    const di = rules.findIndex((r) => r?.clash_mode === 'Direct');
    const pos = atTop ? Math.min(di >= 0 ? di + 1 : 1, rules.length) : rules.length;
    onUpdateConfig(addRouteRuleToConfig(rawConfig, rule, pos));
    setMVal('');
    onNotify(`已插入主路由规则 #${pos + 1}`);
  };
  const list = all ? rules : rules.slice(0, 12);
  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">主路由规则编排（route.rules）<span className="badge badge-sky">{rules.length} 条</span></h2>
        {rules.length > 12 && <button className="btn btn-sm" onClick={() => setAll((v) => !v)}>{all ? '收起' : `展开全部 ${rules.length} 条`}</button>}
      </div>
      <div className="sub-card">
        <div className="grid-3">
          <div className="field"><label>匹配字段</label><select className="select" value={mKey} onChange={(e) => setMKey(e.target.value)}>{KEYS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="field"><label>目标出站</label><select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>{targets.map((t) => <option key={t} value={t}>{t}</option>)}<option value="__reject__">reject（拦截）</option></select></div>
          <div className="field"><label>插入位置</label><select className="select" value={atTop ? 'top' : 'end'} onChange={(e) => setAtTop(e.target.value === 'top')}><option value="top">靠前（Direct 后）</option><option value="end">末尾</option></select></div>
        </div>
        <div className="row">
          <input className="input mono" style={{ flex: 1 }} placeholder="逗号分隔（如 openai.com, claude.ai）" value={mVal} onChange={(e) => setMVal(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
          <button className="btn btn-primary btn-sm" onClick={add}>+ 添加规则</button>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {list.map((r, i) => (
          <div key={i} className="rule-row">
            <div style={{ minWidth: 0, flex: 1 }}>
              <span className="badge badge-muted mono">#{i + 1}</span>{' '}
              <span className={`badge ${r?.action === 'reject' ? 'badge-rose' : r?.outbound ? 'badge-emerald' : 'badge-purple'}`}>{r?.outbound ? `→ ${r.outbound}` : `action:${r?.action || 'route'}`}</span>{' '}
              <span className="mono muted" style={{ wordBreak: 'break-all' }}>{descRule(r)}</span>
            </div>
            <div className="row">
              <button className="btn btn-xs" disabled={i === 0} onClick={() => onUpdateConfig(moveRouteRuleInConfig(rawConfig, i, i - 1))}>↑</button>
              <button className="btn btn-xs" disabled={i === rules.length - 1} onClick={() => onUpdateConfig(moveRouteRuleInConfig(rawConfig, i, i + 1))}>↓</button>
              <button className="btn btn-xs" onClick={() => onUpdateConfig(removeRouteRuleFromConfig(rawConfig, i))}>删</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
