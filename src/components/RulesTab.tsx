import React, { useMemo, useState } from 'react';
import { FileText, FlaskConical, LayoutGrid, Radio, Split } from 'lucide-react';
import { simulateDomainMatch } from '../core/analyzer';
import { evaluatePolicyMatrix, parseClassicalRulesText } from '../core/ruleImport';
import { DnsRulesCard } from './DnsRulesCard';
import { DnsServersCard } from './DnsServersCard';
import { RouteRulesCard } from './RouteRulesCard';
import { RuleSetsManagerCard } from './RuleSetsManagerCard';
import type { ConfigAnalysis } from '../core/types';

type RulesSubView = 'all' | 'local' | 'dns' | 'route' | 'sim';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  localRuleSets: Record<string, any>;
  onSaveLocalRuleSet: (tag: string, data: any) => Promise<boolean>;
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
  if (hasDom && isoKeys.length === 0) return true;
  if (!hasDom && isoKeys.length === 1) return true;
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
  const [subView, setSubView] = useState<RulesSubView>('all');

  const localTags = useMemo(() => {
    const found = analysis.expandedRuleSets
      .filter((r) => r.type === 'local' && r.format === 'source')
      .map((r) => r.tag);
    return found.length > 0 ? found : ['proxy', 'direct', 'block'];
  }, [analysis.expandedRuleSets]);

  const [selectedTag, setSelectedTag] = useState<string>(localTags[0] || 'proxy');
  const activeTag = localTags.includes(selectedTag) ? selectedTag : (localTags[0] || 'proxy');

  const [addField, setAddField] = useState<RuleField>('domain_suffix');
  const [bulkInput, setBulkInput] = useState('');
  const [savingLocal, setSavingLocal] = useState(false);
  const [expandedFields, setExpandedFields] = useState<Record<string, boolean>>({});

  const [simDomain, setSimDomain] = useState('openai.com');
  const [simMode, setSimMode] = useState(analysis.clashModes[0] || 'Rule');
  const effectiveSimMode = analysis.clashModes.includes(simMode) ? simMode : (analysis.clashModes[0] || 'Rule');
  const [simQtype, setSimQtype] = useState<'A' | 'AAAA'>('A');
  const [simIpVer, setSimIpVer] = useState<4 | 6>(4);
  const [simNet, setSimNet] = useState<'tcp' | 'udp'>('tcp');
  const [showMatrix, setShowMatrix] = useState(false);

  const activeRuleSetPath = useMemo(() => {
    const found = analysis.expandedRuleSets.find((r) => r.tag === activeTag);
    return found?.path || `./source/${activeTag}.json`;
  }, [analysis.expandedRuleSets, activeTag]);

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

  const persistRuleMap = async (nextMap: Record<RuleField, string[]>): Promise<boolean> => {
    const nextRules: Record<string, any>[] = [];

    const domObj: Record<string, string[]> = {};
    for (const k of DOMAIN_FIELDS) {
      const arr = Array.from(new Set((nextMap[k] || []).map((s) => s.trim()).filter(Boolean)));
      if (arr.length > 0) domObj[k] = arr;
    }
    if (Object.keys(domObj).length > 0) nextRules.push(domObj);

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

    nextRules.push(...passthroughRules);

    const nextDoc = {
      ...currentDoc,
      version: currentDoc.version || 1,
      rules: nextRules
    };
    setSavingLocal(true);
    try {
      return await onSaveLocalRuleSet(activeTag, nextDoc);
    } finally {
      setSavingLocal(false);
    }
  };

  const handleBulkAdd = async () => {
    const parsed = parseClassicalRulesText(bulkInput, addField);
    if (parsed.count === 0) return;
    const nextMap: Record<RuleField, string[]> = { ...editableMap };
    for (const k of ALL_FIELDS) {
      if (parsed.buckets[k].length > 0) {
        nextMap[k] = [...(nextMap[k] || []), ...parsed.buckets[k]];
      }
    }
    const ok = await persistRuleMap(nextMap);
    if (ok) {
      setBulkInput('');
    }
  };

  const handleRemoveItem = async (field: RuleField, val: string) => {
    const nextMap: Record<RuleField, string[]> = {
      ...editableMap,
      [field]: (editableMap[field] || []).filter((x) => x !== val)
    };
    await persistRuleMap(nextMap);
  };

  const matrixRows = useMemo(
    () => (showMatrix ? evaluatePolicyMatrix(analysis.parsed, localRuleSets) : []),
    [showMatrix, analysis.parsed, localRuleSets]
  );

  const simResult = useMemo(() => {
    if (!analysis.parsed || !simDomain.trim()) return null;
    return simulateDomainMatch(analysis.parsed, {
      domain: simDomain,
      clashMode: effectiveSimMode,
      queryType: simQtype,
      ipVersion: simIpVer,
      network: simNet,
      localRules: localRuleSets
    });
  }, [analysis.parsed, simDomain, effectiveSimMode, simQtype, simIpVer, simNet, localRuleSets]);

  const dnsRulesCount = Array.isArray(analysis.parsed?.dns?.rules) ? analysis.parsed.dns.rules.length : 0;
  const routeRulesCount = Array.isArray(analysis.parsed?.route?.rules) ? analysis.parsed.route.rules.length : 0;

  return (
    <>
      <div className="subnav-bar">
        <button className={`subnav-pill ${subView === 'all' ? 'active' : ''}`} onClick={() => setSubView('all')}>
          <LayoutGrid className="ico-sm" strokeWidth={1.75} />
          全部
        </button>
        <button className={`subnav-pill ${subView === 'local' ? 'active' : ''}`} onClick={() => setSubView('local')}>
          <FileText className="ico-sm" strokeWidth={1.75} />
          本地规则 ({localTags.length})
        </button>
        <button className={`subnav-pill ${subView === 'dns' ? 'active' : ''}`} onClick={() => setSubView('dns')}>
          <Radio className="ico-sm" strokeWidth={1.75} />
          DNS ({dnsRulesCount})
        </button>
        <button className={`subnav-pill ${subView === 'route' ? 'active' : ''}`} onClick={() => setSubView('route')}>
          <Split className="ico-sm" strokeWidth={1.75} />
          路由与规则集 ({routeRulesCount})
        </button>
        <button className={`subnav-pill ${subView === 'sim' ? 'active' : ''}`} onClick={() => setSubView('sim')}>
          <FlaskConical className="ico-sm" strokeWidth={1.75} />
          命中模拟器
        </button>
      </div>

      {(subView === 'all' || subView === 'local') && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              本地自定义分流规则
              <span className="badge badge-emerald">热生效 · v{currentDoc.version || 1}</span>
              {passthroughRules.length > 0 && (
                <span className="badge badge-muted">保留 {passthroughRules.length} 条复合规则</span>
              )}
            </h2>
            <div className="segmented">
              {localTags.map((tag) => (
                <button key={tag} className={activeTag === tag ? 'active' : ''} onClick={() => setSelectedTag(tag)}>
                  {tag === 'proxy' ? '强制代理 (proxy)' : tag === 'direct' ? '强制直连 (direct)' : tag === 'block' ? '屏蔽拦截 (block)' : tag}
                </button>
              ))}
            </div>
          </div>

          <div className="muted">
            文件：<span className="mono">{activeRuleSetPath}</span>（自动分离域名/IP/端口/包名规则项，避免误组合成 AND 条件）
          </div>

          <div className="grid-2">
            <div className="field">
              <label>默认添加类型（经典规则前缀与 IP CIDR 会自动识别归类）</label>
              <select className="select" value={addField} onChange={(e) => setAddField(e.target.value as RuleField)}>
                {ALL_FIELDS.map((k) => (
                  <option key={k} value={k}>{FIELD_LABELS[k]}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>智能批量导入（兼容 Surge/Clash/QX 经典规则 DOMAIN-SUFFIX,xx / ||ad^ / +.xx 及纯域名）</label>
              <div className="row">
                <textarea
                  className="textarea mono flex-1"
                  rows={1}
                  placeholder={addField === 'port' ? '如: 41641 3478' : addField === 'package_name' ? '如: com.miHoYo.Yuanshen' : '例如: example.com 或 DOMAIN-SUFFIX,openai.com,Proxy'}
                  value={bulkInput}
                  onChange={(e) => setBulkInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !bulkInput.includes('\n')) {
                      e.preventDefault();
                      void handleBulkAdd();
                    }
                  }}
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
                  <div className="chip-list">
                    {(expandedFields[field] ? editableMap[field] : editableMap[field].slice(0, 60)).map((val) => (
                      <span key={val} className="chip mono">
                        {val}
                        <button title="删除" disabled={savingLocal} onClick={() => void handleRemoveItem(field, val)}>×</button>
                      </span>
                    ))}
                    {editableMap[field].length > 60 && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setExpandedFields((prev) => ({ ...prev, [field]: !prev[field] }))}
                      >
                        {expandedFields[field] ? '收起' : `展开全部 (${editableMap[field].length})`}
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="muted">暂无条目</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {(subView === 'all' || subView === 'dns') && (
        <>
          <DnsServersCard rawConfig={rawConfig} analysis={analysis} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />
          <DnsRulesCard rawConfig={rawConfig} analysis={analysis} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />
        </>
      )}

      {(subView === 'all' || subView === 'route') && (
        <>
          <RuleSetsManagerCard rawConfig={rawConfig} analysis={analysis} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />
          <RouteRulesCard rawConfig={rawConfig} analysis={analysis} onUpdateConfig={onUpdateConfig} onNotify={onNotify} />
        </>
      )}

      {(subView === 'all' || subView === 'sim') && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">DNS 与路由命中模拟器</h2>
            <button className="btn btn-sm" onClick={() => setShowMatrix((v) => !v)}>
              {showMatrix ? '收起场景矩阵' : '5 类场景矩阵自检'}
            </button>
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
                <select className="select flex-1" value={effectiveSimMode} onChange={(e) => setSimMode(e.target.value)}>
                  {analysis.clashModes.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <select className="select flex-1" value={simNet} onChange={(e) => setSimNet(e.target.value as 'tcp' | 'udp')}>
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label>DNS 查询 / 路由 IP 版本</label>
              <div className="row">
                <select className="select flex-1" value={simQtype} onChange={(e) => setSimQtype(e.target.value as 'A' | 'AAAA')}>
                  <option value="A">DNS A (IPv4)</option>
                  <option value="AAAA">DNS AAAA (IPv6)</option>
                </select>
                <select className="select flex-1" value={simIpVer} onChange={(e) => setSimIpVer(Number(e.target.value) as 4 | 6)}>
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
                  <div className="muted">纯 IP 输入直达路由层，跳过 DNS 解析</div>
                ) : (
                  simResult.dnsTrace.filter((s) => s.matched).map((s) => (
                    <div key={s.index} className="col-stack">
                      <div>
                        <span className="badge badge-emerald">命中 #{s.index}</span>{' '}
                        <strong className="mono">{s.result}</strong>
                      </div>
                      <div className="muted mono">{s.summary}</div>
                    </div>
                  ))
                )}
              </div>
              <div className="stat-box">
                <span className="stat-label">路由规则命中轨迹 ({simNet.toUpperCase()})</span>
                {simResult.routeTrace.filter((s) => s.matched).map((s) => (
                  <div key={s.index} className="col-stack">
                    <div>
                      <span className={`badge ${s.result.startsWith('outbound') || s.result.includes('reject') ? 'badge-sky' : 'badge-muted'}`}>
                        #{s.index}
                      </span>{' '}
                      <strong className="mono">{s.result}</strong>
                    </div>
                    <div className="muted mono">{s.summary}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {showMatrix && matrixRows.length > 0 && (
            <div className="sub-card">
              <strong>模式 × DNS (A/AAAA) × 路由全景行为矩阵</strong>
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>典型场景</th>
                      <th>Rule DNS (A)</th>
                      <th>Rule DNS (AAAA)</th>
                      <th>Rule 路由</th>
                      <th>Global 路由</th>
                      <th>Direct 路由</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matrixRows.map((row) => (
                      <tr key={row.label}>
                        <td>
                          <strong>{row.label}</strong> <span className="muted mono">({row.sampleTarget})</span>
                        </td>
                        <td className="mono">{row.ruleDnsA}</td>
                        <td className="mono">{row.ruleDnsAAAA}</td>
                        <td className="mono"><span className="badge badge-sky">{row.ruleRoute}</span></td>
                        <td className="mono">{row.globalRoute}</td>
                        <td className="mono">{row.directRoute}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};
