import React, { useMemo, useState } from 'react';
import { simulateDomainMatch } from '../core/analyzer';
import { switchRuleSetDownloadChannel, switchRuleSetMirror } from '../core/presets';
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

type RuleField =
  | 'domain_suffix'
  | 'domain'
  | 'domain_keyword'
  | 'domain_regex'
  | 'ip_cidr'
  | 'port'
  | 'package_name'
  | 'process_name';

const ALL_FIELDS: RuleField[] = [
  'domain_suffix',
  'domain',
  'domain_keyword',
  'domain_regex',
  'ip_cidr',
  'port',
  'package_name',
  'process_name'
];

const DOMAIN_FIELDS: RuleField[] = ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex'];
const ISOLATED_FIELDS: RuleField[] = ['ip_cidr', 'port', 'package_name', 'process_name'];

const FIELD_LABELS: Record<RuleField, string> = {
  domain_suffix: '域名后缀 (domain_suffix)',
  domain: '完整域名 (domain)',
  domain_keyword: '关键词 (domain_keyword)',
  domain_regex: '域名正则 (domain_regex)',
  ip_cidr: 'IP CIDR (ip_cidr)',
  port: '端口 (port)',
  package_name: 'Android 包名 (package_name)',
  process_name: '进程名 (process_name)'
};

function isSimpleEditableHeadlessRule(r: any): boolean {
  if (!r || typeof r !== 'object' || r.type || r.invert) return false;
  const keys = Object.keys(r);
  if (keys.length === 0) return true;
  if (!keys.every((k) => (ALL_FIELDS as string[]).includes(k))) return false;
  const hasDom = keys.some((k) => (DOMAIN_FIELDS as string[]).includes(k));
  const isoKeys = keys.filter((k) => (ISOLATED_FIELDS as string[]).includes(k));
  // Pure domain group, pure single isolated dimension, or legacy RulesTab {domain*, ip_cidr}
  if (hasDom && isoKeys.length === 0) return true;
  if (!hasDom && isoKeys.length === 1) return true;
  if (hasDom && isoKeys.length === 1 && isoKeys[0] === 'ip_cidr') return true;
  return false;
}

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
  const [dlChannel, setDlChannel] = useState('');

  const [simDomain, setSimDomain] = useState('openai.com');
  const [simMode, setSimMode] = useState(analysis.clashModes[0] || 'Rule');
  const [simQtype, setSimQtype] = useState<'A' | 'AAAA'>('A');
  const [simIpVer, setSimIpVer] = useState<4 | 6>(4);
  const [simNet, setSimNet] = useState<'tcp' | 'udp'>('tcp');

  const currentDoc = localRuleSets[activeTag] || { version: 1, rules: [] };

  const { editableMap, passthroughRules } = useMemo(() => {
    const merged: Record<RuleField, string[]> = {
      domain_suffix: [],
      domain: [],
      domain_keyword: [],
      domain_regex: [],
      ip_cidr: [],
      port: [],
      package_name: [],
      process_name: []
    };
    const passthrough: any[] = [];
    const rules = Array.isArray(currentDoc.rules) ? currentDoc.rules : [];
    for (const r of rules) {
      if (!isSimpleEditableHeadlessRule(r)) {
        passthrough.push(r);
        continue;
      }
      for (const k of ALL_FIELDS) {
        const v = r?.[k];
        if (typeof v === 'string' || typeof v === 'number') {
          merged[k].push(String(v));
        } else if (Array.isArray(v)) {
          merged[k].push(...v.filter((x: any) => typeof x === 'string' || typeof x === 'number').map(String));
        }
      }
    }
    return { editableMap: merged, passthroughRules: passthrough };
  }, [currentDoc]);

  const persistRuleMap = async (nextMap: Record<RuleField, string[]>) => {
    const nextRules: Record<string, any>[] = [];

    // 1. Domain matcher rule object (OR-ed internally by sing-box)
    const domObj: Record<string, string[]> = {};
    for (const k of DOMAIN_FIELDS) {
      const arr = Array.from(new Set((nextMap[k] || []).map((s) => s.trim()).filter(Boolean)));
      if (arr.length > 0) domObj[k] = arr;
    }
    if (Object.keys(domObj).length > 0) nextRules.push(domObj);

    // 2. Orthogonal dimension rule objects (separate objects so sing-box ORs them instead of AND-ing domain + port!)
    for (const k of ISOLATED_FIELDS) {
      const arr = Array.from(new Set((nextMap[k] || []).map((s) => s.trim()).filter(Boolean)));
      if (arr.length === 0) continue;
      if (k === 'port') {
        const nums = arr.map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
        if (nums.length > 0) nextRules.push({ port: nums });
      } else {
        nextRules.push({ [k]: arr });
      }
    }

    // 3. Preserve untouched composite / logical / unknown-key rules verbatim
    nextRules.push(...passthroughRules);

    const nextDoc = {
      ...currentDoc,
      version: currentDoc.version || 1,
      rules: nextRules
    };
    setSavingLocal(true);
    try {
      await onSaveLocalRuleSet(activeTag, nextDoc);
    } finally {
      setSavingLocal(false);
    }
  };

  const handleBulkAdd = async () => {
    const sep = addField === 'domain_regex' ? /[\r\n]+/ : /[\r\n,;\s]+/;
    const items = bulkInput
      .split(sep)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    const nextMap: Record<RuleField, string[]> = { ...editableMap };
    for (const raw of items) {
      let targetField = addField;
      let val = raw;
      if (addField === 'port' && /^\d+$/.test(raw)) {
        val = raw;
      } else if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(raw) || (raw.includes(':') && /^[0-9a-fA-F:/]+$/.test(raw))) {
        targetField = 'ip_cidr';
        val = raw.includes('/') ? raw : `${raw}/${raw.includes(':') ? 128 : 32}`;
      } else if (DOMAIN_FIELDS.includes(addField) && addField !== 'domain_regex') {
        val = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      }
      nextMap[targetField] = [...(nextMap[targetField] || []), val];
    }
    setBulkInput('');
    await persistRuleMap(nextMap);
  };

  const handleRemoveItem = async (field: RuleField, val: string) => {
    const nextMap: Record<RuleField, string[]> = {
      ...editableMap,
      [field]: (editableMap[field] || []).filter((x) => x !== val)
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
      network: simNet,
      localRules: localRuleSets
    });
  }, [analysis.parsed, simDomain, simMode, simQtype, simIpVer, simNet, localRuleSets]);

  const applyMirror = (mirror: 'jsdelivr' | 'gh-proxy' | 'raw') => {
    const next = switchRuleSetMirror(rawConfig, mirror);
    if (next === rawConfig) {
      onNotify('远程规则集已是该镜像源或无匹配 GitHub 规则集');
      return;
    }
    onUpdateConfig(next);
    onNotify(`已批量切换远程规则集镜像源为 ${mirror}（记得点右上角保存）`);
  };

  const usesHttpClients = analysis.httpClientTags.length > 0;
  const channelOptions = usesHttpClients ? analysis.httpClientTags : analysis.outboundTags;

  const applyDownloadChannel = () => {
    if (!dlChannel) return;
    const next = switchRuleSetDownloadChannel(rawConfig, dlChannel === '__clear__' ? '' : dlChannel);
    if (next === rawConfig) {
      onNotify('远程规则集下载通道无变化');
      return;
    }
    onUpdateConfig(next);
    onNotify(`已批量更新远程规则集 ${usesHttpClients ? 'http_client' : 'download_detour'}（记得点右上角保存）`);
  };

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">
            本地自定义分流规则
            <span className="badge badge-emerald">保存后热生效 · 无损 v{currentDoc.version || 1}</span>
            {passthroughRules.length > 0 && (
              <span className="badge badge-purple">已无损保留 {passthroughRules.length} 条复合规则</span>
            )}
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
          对应文件：<span className="mono">./source/{activeTag}.json</span>（自动分离域名/IP/端口/包名独立规则项，避免多字段误变 AND 条件）
        </div>

        <div className="grid-2">
          <div className="field">
            <label>添加类型（粘贴 IPv4/IPv6 CIDR 会自动归类到 ip_cidr）</label>
            <select className="select" value={addField} onChange={(e) => setAddField(e.target.value as RuleField)}>
              {ALL_FIELDS.map((k) => (
                <option key={k} value={k}>{FIELD_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>批量输入（每行或空格分隔；正则按行分隔）</label>
            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1 }}
                placeholder={addField === 'port' ? '如: 41641 3478' : addField === 'package_name' ? '如: com.miHoYo.Yuanshen' : '例如: example.com 1.2.3.4/32'}
                value={bulkInput}
                onChange={(e) => setBulkInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleBulkAdd(); }}
              />
              <button className="btn btn-primary" disabled={savingLocal} onClick={() => void handleBulkAdd()}>
                {savingLocal ? '写入中…' : '添加并生效'}
              </button>
            </div>
          </div>
        </div>

        <div className="grid-2">
          {ALL_FIELDS.filter((field) => field === addField || (editableMap[field]?.length || 0) > 0 || ['domain_suffix', 'domain', 'domain_keyword', 'ip_cidr'].includes(field)).map((field) => (
            <div key={field} className="stat-box">
              <span className="stat-label">{FIELD_LABELS[field]} ({editableMap[field]?.length || 0})</span>
              {editableMap[field]?.length ? (
                <div className="chip-list" style={{ marginTop: 6 }}>
                  {editableMap[field].slice(0, 60).map((val) => (
                    <span key={val} className="chip mono">
                      {val}
                      <button title="删除" onClick={() => void handleRemoveItem(field, val)}>×</button>
                    </span>
                  ))}
                  {editableMap[field].length > 60 && (
                    <span className="badge badge-muted">… 共 {editableMap[field].length} 条</span>
                  )}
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
            <span className="muted">镜像：</span>
            <button className="btn btn-sm" onClick={() => applyMirror('jsdelivr')}>jsDelivr</button>
            <button className="btn btn-sm" onClick={() => applyMirror('gh-proxy')}>gh-proxy</button>
            <button className="btn btn-sm" onClick={() => applyMirror('raw')}>Raw</button>
            {channelOptions.length > 0 && (
              <>
                <span className="muted" style={{ marginLeft: 6 }}>下载通道：</span>
                <select className="select mono" style={{ width: 'auto', padding: '4px 8px' }} value={dlChannel} onChange={(e) => setDlChannel(e.target.value)}>
                  <option value="">选择 {usesHttpClients ? 'http_client' : 'download_detour'}…</option>
                  {channelOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                  <option value="__clear__">（清空恢复默认）</option>
                </select>
                <button className="btn btn-sm btn-primary" disabled={!dlChannel} onClick={applyDownloadChannel}>批量应用</button>
              </>
            )}
          </div>
        </div>
        <div className="grid-2">
          {analysis.expandedRuleSets.map((rs) => (
            <div key={rs.tag} className="stat-box">
              <div className="row-between">
                <strong className="mono">{rs.tag}</strong>
                <div className="row">
                  <span className={`badge ${rs.type === 'local' ? 'badge-emerald' : rs.type === 'inline' ? 'badge-amber' : 'badge-sky'}`}>{rs.type}</span>
                  {rs.format && <span className="badge badge-muted">{rs.format}</span>}
                  {rs.isBatch && <span className="badge badge-purple">1.14 批量模板</span>}
                </div>
              </div>
              <div className="muted mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                {rs.url || rs.path || (rs.type === 'inline' ? `内联规则集（${rs.rulesCount ?? 0} 条规则）` : '')}
              </div>
              {(rs.http_client || rs.download_detour || rs.update_interval) && (
                <div className="muted">
                  {rs.http_client ? `http_client: ${rs.http_client}` : rs.download_detour ? `download_detour: ${rs.download_detour}` : '默认直连'}
                  {rs.update_interval ? ` · 更新: ${rs.update_interval}` : ''}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <RouteRulesCard rawConfig={rawConfig} analysis={analysis} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />

      <div className="card">
        <div className="card-header">
          <h2 className="card-title">DNS & 路由全栈命中模拟器（支持 TCP/UDP · IPv4/IPv6 · 端口 · 包名）</h2>
        </div>
        <div className="grid-3">
          <div className="field">
            <label>测试目标（域名 / IP:端口 / IPv6 / Android 包名）</label>
            <input
              className="input mono"
              value={simDomain}
              onChange={(e) => setSimDomain(e.target.value)}
              placeholder="yuanshen.com / 100.105.104.16:41641 / fd7a:115c:a1e0::1"
            />
          </div>
          <div className="field">
            <label>Clash 模式 & 传输层协议</label>
            <div className="row">
              <select className="select" style={{ flex: 1 }} value={simMode} onChange={(e) => setSimMode(e.target.value)}>
                {analysis.clashModes.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <select className="select" style={{ flex: 1 }} value={simNet} onChange={(e) => setSimNet(e.target.value as 'tcp' | 'udp')}>
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </select>
            </div>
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
              {simResult.dnsTrace.filter((s) => s.matched).length === 0 ? (
                <div className="muted" style={{ marginTop: 6 }}>纯 IP 输入直达路由层，跳过 DNS 解析</div>
              ) : (
                simResult.dnsTrace.filter((s) => s.matched).map((s) => (
                  <div key={s.index} style={{ marginTop: 6 }}>
                    <span className="badge badge-emerald">命中 #{s.index}</span>{' '}
                    <strong className="mono">{s.result}</strong>
                    <div className="muted mono">{s.summary}</div>
                  </div>
                ))
              )}
            </div>
            <div className="stat-box">
              <span className="stat-label">路由规则命中轨迹 ({simNet.toUpperCase()})</span>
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
