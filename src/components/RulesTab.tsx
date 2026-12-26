import React, { useMemo, useState } from 'react';
import { FileText, FlaskConical, LayoutGrid, Radio, Split, X } from 'lucide-react';
import { simulateDomainMatch } from '../core/analyzer';
import { ALL_FIELDS, FIELD_LABELS, addRules, localSources, readRules, removeRule, useRuleWriter, type RuleField, type RuleFiles } from './rulesLocal';
import { evaluatePolicyMatrix } from '../core/ruleImport';
import { DnsRulesCard } from './DnsRulesCard';
import { DnsServersCard } from './DnsServersCard';
import { RouteRulesCard } from './RouteRulesCard';
import { RuleSetsManagerCard } from './RuleSetsManagerCard';
import type { ConfigAnalysis, TraceStep } from '../core/types';

const visibleTrace = (step: TraceStep) => step.matched || step.result === '已跳过' || step.summary.startsWith('无法确定');

type RulesSubView = 'all' | 'local' | 'dns' | 'route' | 'sim';

interface Props extends RuleFiles {
  rawConfig: string;
  analysis: ConfigAnalysis;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const RulesTab: React.FC<Props> = props => <RulesContent key={props.workspaceEpoch} {...props} />;

const RulesContent: React.FC<Props> = props => {
  const { rawConfig, analysis, localRuleSets, onUpdateConfig, onNotify } = props;
  const [subView, setSubView] = useState<RulesSubView>('all');
  const sources = useMemo(() => localSources(analysis), [analysis]);
  const localTags = sources.map(rs => rs.tag);
  const [selectedTag, setSelectedTag] = useState('');
  const active = sources.find(rs => rs.tag === selectedTag) ?? sources[0];
  const activeTag = active?.tag;
  const { reason, doc, saving, submit } = useRuleWriter(props, active);
  const { editableMap, passthroughRules } = useMemo(() => readRules(doc), [doc]);

  const [addField, setAddField] = useState<RuleField>('domain_suffix');
  const [bulkInput, setBulkInput] = useState('');
  const [expandedFields, setExpandedFields] = useState<Record<string, boolean>>({});

  const [simDomain, setSimDomain] = useState('openai.com');
  const [simMode, setSimMode] = useState(analysis.clashModes[0] || 'Rule');
  const effectiveSimMode = analysis.clashModes.includes(simMode) ? simMode : (analysis.clashModes[0] || 'Rule');
  const [simQtype, setSimQtype] = useState<'A' | 'AAAA'>('A');
  const [simIpVer, setSimIpVer] = useState<4 | 6>(4);
  const [simNet, setSimNet] = useState<'tcp' | 'udp'>('tcp');
  const [showMatrix, setShowMatrix] = useState(false);

  const handleBulkAdd = async () => {
    if (reason) return;
    try {
      if (await submit(addRules(bulkInput, addField))) {
        setBulkInput(prev => prev === bulkInput ? '' : prev);
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : '规则集写入失败', false);
    }
  };

  const handleRemoveItem = async (field: RuleField, val: string) => {
    try { await submit(removeRule(field, val)); }
    catch { onNotify('规则集写入失败', false); }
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
        <button aria-pressed={subView === 'all'} className={`subnav-pill ${subView === 'all' ? 'active' : ''}`} onClick={() => setSubView('all')}>
          <LayoutGrid className="ico-sm" strokeWidth={1.75} />
          全部
        </button>
        <button aria-pressed={subView === 'local'} className={`subnav-pill ${subView === 'local' ? 'active' : ''}`} onClick={() => setSubView('local')}>
          <FileText className="ico-sm" strokeWidth={1.75} />
          本地规则 ({localTags.length})
        </button>
        <button aria-pressed={subView === 'dns'} className={`subnav-pill ${subView === 'dns' ? 'active' : ''}`} onClick={() => setSubView('dns')}>
          <Radio className="ico-sm" strokeWidth={1.75} />
          DNS ({dnsRulesCount})
        </button>
        <button aria-pressed={subView === 'route'} className={`subnav-pill ${subView === 'route' ? 'active' : ''}`} onClick={() => setSubView('route')}>
          <Split className="ico-sm" strokeWidth={1.75} />
          路由与规则集 ({routeRulesCount})
        </button>
        <button aria-pressed={subView === 'sim'} className={`subnav-pill ${subView === 'sim' ? 'active' : ''}`} onClick={() => setSubView('sim')}>
          <FlaskConical className="ico-sm" strokeWidth={1.75} />
          命中模拟器
        </button>
      </div>

      {(subView === 'all' || subView === 'local') && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              本地自定义分流规则
              {!reason && <span className="badge badge-emerald">热生效 · v{String(doc.version || 1)}</span>}
              {passthroughRules.length > 0 && (
                <span className="badge badge-muted">保留 {passthroughRules.length} 条复合规则</span>
              )}
            </h2>
            <div className="segmented">
              {localTags.map((tag) => (
                <button key={tag} className={activeTag === tag ? 'active' : ''} aria-pressed={activeTag === tag} onClick={() => { setSelectedTag(tag); setBulkInput(''); }}>
                  {tag === 'proxy' ? '强制代理 (proxy)' : tag === 'direct' ? '强制直连 (direct)' : tag === 'block' ? '屏蔽拦截 (block)' : tag}
                </button>
              ))}
            </div>
          </div>

          {reason && <div role="alert" className="muted">只读 · {reason}</div>}
          <div className="muted">
            文件：<span className="mono">{active?.path ?? '未选择'}</span>（自动分离域名/IP/端口/包名规则项，避免误组合成 AND 条件）
          </div>

          <div className="grid-2">
            <div className="field">
              <label>默认添加类型（经典规则前缀与 IP CIDR 会自动识别归类）</label>
              <select aria-label="匹配字段" className="select" value={addField} onChange={(e) => setAddField(e.target.value as RuleField)}>
                {ALL_FIELDS.map((k) => (
                  <option key={k} value={k}>{FIELD_LABELS[k]}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>智能批量导入（兼容 Surge/Clash/QX 经典规则 DOMAIN-SUFFIX,xx / ||ad^ / +.xx 及纯域名）</label>
              <div className="row">
                <textarea aria-label="批量匹配内容"
                  className="textarea mono flex-1"
                  rows={1}
                  placeholder={addField === 'port' ? '如: 41641 3478' : addField === 'package_name' ? '如: com.miHoYo.Yuanshen' : '例如: example.com 或 DOMAIN-SUFFIX,openai.com,Proxy'}
                  disabled={!!reason} value={bulkInput}
                  onChange={(e) => setBulkInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey && !bulkInput.includes('\n')) {
                      e.preventDefault();
                      void handleBulkAdd();
                    }
                  }}
                />
                <button className="btn btn-primary" disabled={!!reason || saving} onClick={() => void handleBulkAdd()}>
                  {saving ? '写入中…' : '添加并生效'}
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
                        <button title="删除" disabled={!!reason || saving} onClick={() => void handleRemoveItem(field, val)}><X className="ico-sm" strokeWidth={1.75} /></button>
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
              <input aria-label="测试目标"
                className="input mono"
                value={simDomain}
                onChange={(e) => setSimDomain(e.target.value)}
                placeholder="yuanshen.com / 100.105.104.16:41641 / fd7a:115c:a1e0::1"
              />
            </div>
            <div className="field">
              <label>Clash 模式 & 传输层协议</label>
              <div className="row">
                <select aria-label="模拟模式" className="select flex-1" value={effectiveSimMode} onChange={(e) => setSimMode(e.target.value)}>
                  {analysis.clashModes.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <select aria-label="模拟网络类型" className="select flex-1" value={simNet} onChange={(e) => setSimNet(e.target.value as 'tcp' | 'udp')}>
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label>DNS 查询 / 路由 IP 版本</label>
              <div className="row">
                <select aria-label="DNS 查询类型" className="select flex-1" value={simQtype} onChange={(e) => setSimQtype(e.target.value as 'A' | 'AAAA')}>
                  <option value="A">DNS A (IPv4)</option>
                  <option value="AAAA">DNS AAAA (IPv6)</option>
                </select>
                <select aria-label="IP 版本" className="select flex-1" value={simIpVer} onChange={(e) => setSimIpVer(Number(e.target.value) as 4 | 6)}>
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
                {simResult.dnsTrace.filter(visibleTrace).length === 0 ? (
                  <div className="muted">纯 IP 输入直达路由层，跳过 DNS 解析</div>
                ) : (
                  simResult.dnsTrace.filter(visibleTrace).map((s) => (
                    <div key={s.index} className="col-stack">
                      <div>
                        <span className={s.matched ? 'badge badge-emerald' : 'badge badge-muted'}>{s.matched ? '命中' : '未命中'} #{s.index}</span>{' '}
                        <strong className="mono">{s.result}</strong>
                      </div>
                      <div className="muted mono">{s.summary}</div>
                    </div>
                  ))
                )}
              </div>
              <div className="stat-box">
                <span className="stat-label">路由规则命中轨迹 ({simNet.toUpperCase()})</span>
                {simResult.routeTrace.filter(visibleTrace).map((s) => (
                  <div key={s.index} className="col-stack">
                    <div>
                      <span className={`badge ${s.result.startsWith('outbound') || s.result.includes('reject') ? 'badge-sky' : 'badge-muted'}`}>
                        {s.matched ? '命中' : '未命中'} #{s.index}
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
