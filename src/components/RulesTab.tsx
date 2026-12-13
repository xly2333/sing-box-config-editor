import React, { useMemo, useState } from 'react';
import { simulateDomainMatch } from '../core/analyzer';
import { switchRuleSetMirror } from '../core/presets';
import { RouteRulesCard } from './RouteRulesCard';
import type { ConfigAnalysis } from '../core/types';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  localRuleSets: Record<string, any>;
  onSaveLocalRuleSet: (tag: string, data: any) => Promise<void>;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

type RuleField = 'domain_suffix' | 'domain' | 'domain_keyword' | 'ip_cidr';

const FIELD_LABELS: Record<RuleField, string> = {
  domain_suffix: '域名后缀 (domain_suffix)',
  domain: '完整域名 (domain)',
  domain_keyword: '关键词 (domain_keyword)',
  ip_cidr: 'IP CIDR (ip_cidr)'
};

export const RulesTab: React.FC<Props> = ({
  rawConfig,
  analysis,
  localRuleSets,
  onSaveLocalRuleSet,
  onUpdateConfig,
  onNotify
}) => {
  const localTags = useMemo(() => {
    const found = analysis.expandedRuleSets
      .filter((r) => r.type === 'local' && r.format === 'source')
      .map((r) => r.tag);
    return found.length > 0 ? found : ['proxy', 'direct', 'block'];
  }, [analysis.expandedRuleSets]);

  const [activeTag, setActiveTag] = useState<string>(localTags[0] || 'proxy');
  const [addField, setAddField] = useState<RuleField>('domain_suffix');
  const [bulkInput, setBulkInput] = useState('');
  const [savingLocal, setSavingLocal] = useState(false);

  const [simDomain, setSimDomain] = useState('openai.com');
  const [simMode, setSimMode] = useState(analysis.clashModes[0] || 'Rule');
  const [simQtype, setSimQtype] = useState<'A' | 'AAAA'>('A');
  const [simIpVer, setSimIpVer] = useState<4 | 6>(4);

  const currentDoc = localRuleSets[activeTag] || { version: 1, rules: [] };
  const firstRule: Record<string, string[]> = useMemo(() => {
    const merged: Record<string, string[]> = { domain_suffix: [], domain: [], domain_keyword: [], ip_cidr: [] };
    const rules = Array.isArray(currentDoc.rules) ? currentDoc.rules : [];
    for (const r of rules) {
      for (const k of Object.keys(merged) as RuleField[]) {
        const v = r?.[k];
        if (typeof v === 'string') merged[k].push(v);
        else if (Array.isArray(v)) merged[k].push(...v.filter((x: any) => typeof x === 'string'));
      }
    }
    return merged;
  }, [currentDoc]);

  const persistRuleMap = async (nextMap: Record<string, string[]>) => {
    const ruleObj: Record<string, string[]> = {};
    for (const k of ['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr'] as RuleField[]) {
      const arr = Array.from(new Set((nextMap[k] || []).map((s) => s.trim()).filter(Boolean)));
      if (arr.length > 0) ruleObj[k] = arr;
    }
    const nextDoc = {
      version: currentDoc.version || 1,
      rules: Object.keys(ruleObj).length > 0 ? [ruleObj] : []
    };
    setSavingLocal(true);
    try {
      await onSaveLocalRuleSet(activeTag, nextDoc);
    } finally {
      setSavingLocal(false);
    }
  };

  const handleBulkAdd = async () => {
    const items = bulkInput
      .split(/[\r\n,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    const nextMap = { ...firstRule };
    for (const raw of items) {
      let targetField = addField;
      let val = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(raw) || raw.includes(':')) {
        targetField = 'ip_cidr';
        val = raw.includes('/') ? raw : `${raw}/${raw.includes(':') ? 128 : 32}`;
      }
      nextMap[targetField] = [...(nextMap[targetField] || []), val];
    }
    setBulkInput('');
    await persistRuleMap(nextMap);
  };

  const handleRemoveItem = async (field: RuleField, val: string) => {
    const nextMap = {
      ...firstRule,
      [field]: (firstRule[field] || []).filter((x) => x !== val)
    };
    await persistRuleMap(nextMap);
  };

  const simResult = useMemo(() => {
    if (!analysis.parsed || !simDomain.trim()) return null;
    return simulateDomainMatch(analysis.parsed, {
      domain: simDomain,
      clashMode: simMode,
      queryType: simQtype,
      ipVersion: simIpVer,
      localRules: localRuleSets
    });
  }, [analysis.parsed, simDomain, simMode, simQtype, simIpVer, localRuleSets]);

  const applyMirror = (mirror: 'jsdelivr' | 'gh-proxy' | 'raw') => {
    const next = switchRuleSetMirror(rawConfig, mirror);
    if (next === rawConfig) {
      onNotify('远程规则集已是该镜像源或无匹配 GitHub 规则集');
      return;
    }
    onUpdateConfig(next);
    onNotify(`已批量切换远程规则集镜像源为 ${mirror}（记得点右上角保存）`);
  };

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            本地自定义分流规则
            <span className="badge badge-emerald">保存后热生效 · 免重启</span>
          </h2>
          <div className="segmented">
            {localTags.map((tag) => (
              <button key={tag} className={activeTag === tag ? 'active' : ''} onClick={() => setActiveTag(tag)}>
                {tag === 'proxy' ? '🚀 强制代理 (proxy)' : tag === 'direct' ? '🟢 强制直连 (direct)' : tag === 'block' ? '🚫 屏蔽拦截 (block)' : tag}
              </button>
            ))}
          </div>
        </div>

        <div className="muted">
          对应文件：<span className="mono">./source/{activeTag}.json</span>（sing-box 1.10+ 会自动监听本地 source 规则集并热重载）
        </div>

        <div className="grid-2">
          <div className="field">
            <label>添加类型（粘贴 IP / CIDR 时会自动归类到 ip_cidr）</label>
            <select className="select" value={addField} onChange={(e) => setAddField(e.target.value as RuleField)}>
              {(Object.keys(FIELD_LABELS) as RuleField[]).map((k) => (
                <option key={k} value={k}>{FIELD_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>批量输入（每行或空格分隔一个域名/IP）</label>
            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1 }}
                placeholder="例如: example.com github.com 1.2.3.4/32"
                value={bulkInput}
                onChange={(e) => setBulkInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleBulkAdd(); }}
              />
              <button className="btn btn-primary" disabled={savingLocal} onClick={handleBulkAdd}>
                {savingLocal ? '写入中…' : '添加并生效'}
              </button>
            </div>
          </div>
        </div>

        <div className="grid-2">
          {(Object.keys(FIELD_LABELS) as RuleField[]).map((field) => (
            <div key={field} className="stat-box">
              <span className="stat-label">{FIELD_LABELS[field]} ({firstRule[field]?.length || 0})</span>
              {firstRule[field]?.length ? (
                <div className="chip-list" style={{ marginTop: 6 }}>
                  {firstRule[field].map((val) => (
                    <span key={val} className="chip mono">
                      {val}
                      <button title="删除" onClick={() => handleRemoveItem(field, val)}>×</button>
                    </span>
                  ))}
                </div>
              ) : (
                <span className="muted" style={{ marginTop: 4 }}>暂无条目</span>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">规则集展开一览 ({analysis.expandedRuleSets.length})</h2>
          <div className="row">
            <span className="muted">批量切换远程镜像：</span>
            <button className="btn btn-sm" onClick={() => applyMirror('jsdelivr')}>jsDelivr</button>
            <button className="btn btn-sm" onClick={() => applyMirror('gh-proxy')}>gh-proxy</button>
            <button className="btn btn-sm" onClick={() => applyMirror('raw')}>GitHub Raw</button>
          </div>
        </div>
        <div className="grid-2">
          {analysis.expandedRuleSets.map((rs) => (
            <div key={rs.tag} className="stat-box">
              <div className="row-between">
                <strong className="mono">{rs.tag}</strong>
                <div className="row">
                  <span className={`badge ${rs.type === 'local' ? 'badge-emerald' : 'badge-sky'}`}>{rs.type}</span>
                  {rs.isBatch && <span className="badge badge-purple">1.14 批量模板</span>}
                </div>
              </div>
              <div className="muted mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                {rs.url || rs.path}
              </div>
              {rs.http_client && <div className="muted">http_client: {rs.http_client} · 更新: {rs.update_interval || '默认'}</div>}
            </div>
          ))}
        </div>
      </div>

      <RouteRulesCard rawConfig={rawConfig} analysis={analysis} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">DNS & 路由规则命中模拟器</h2>
        </div>
        <div className="grid-3">
          <div className="field">
            <label>测试域名</label>
            <input className="input mono" value={simDomain} onChange={(e) => setSimDomain(e.target.value)} placeholder="yuanshen.com / openai.com" />
          </div>
          <div className="field">
            <label>Clash 模式</label>
            <select className="select" value={simMode} onChange={(e) => setSimMode(e.target.value)}>
              {analysis.clashModes.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div className="field">
            <label>DNS 查询 / 路由 IP 版本</label>
            <div className="row">
              <select className="select" style={{ flex: 1 }} value={simQtype} onChange={(e) => setSimQtype(e.target.value as 'A' | 'AAAA')}>
                <option value="A">DNS A (IPv4)</option>
                <option value="AAAA">DNS AAAA (IPv6)</option>
              </select>
              <select className="select" style={{ flex: 1 }} value={simIpVer} onChange={(e) => setSimIpVer(Number(e.target.value) as 4 | 6)}>
                <option value={4}>路由 IPv4</option>
                <option value={6}>路由 IPv6</option>
              </select>
            </div>
          </div>
        </div>

        {simResult && (
          <div className="grid-2">
            <div className="stat-box">
              <span className="stat-label">DNS 规则命中轨迹</span>
              {simResult.dnsTrace.filter((s) => s.matched).map((s) => (
                <div key={s.index} style={{ marginTop: 6 }}>
                  <span className="badge badge-emerald">命中 #{s.index}</span>{' '}
                  <strong className="mono">{s.result}</strong>
                  <div className="muted mono">{s.summary}</div>
                </div>
              ))}
            </div>
            <div className="stat-box">
              <span className="stat-label">路由规则命中轨迹</span>
              {simResult.routeTrace.filter((s) => s.matched).map((s) => (
                <div key={s.index} style={{ marginTop: 6 }}>
                  <span className={`badge ${s.result.startsWith('outbound') || s.result.includes('reject') ? 'badge-sky' : 'badge-muted'}`}>
                    #{s.index}
                  </span>{' '}
                  <strong className="mono">{s.result}</strong>
                  <div className="muted mono">{s.summary}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
};
