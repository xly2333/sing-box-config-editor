import { StrategyProbe } from './strategyProbe';
import { toStringArray } from '../core/analyzerHelpers';
import { isGroup, isTag, allProviders, setAllProviders, uniqueTag } from './providerPaths';
import { ArrowLeft, Plus, X } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { filterNodesByPattern } from '../core/analyzer';
import {
  convertOutboundGroupTypeInConfig,
  convertRegionalGroupsToManualInConfig,
  isGroupUsingProvider,
  removeOutboundGroupFromConfig,
  renameOutboundGroupInConfig,
  setProviderGroupBinding
} from '../core/configOps';
import { patchJsonc } from '../core/jsonc';
import { autoGenerateCountryGroupsInConfig } from '../core/nodeOps';
import type { ConfigAnalysis, ParsedProviderFile, ProviderNode } from '../core/types';
import { useDialog } from './DialogProvider';

interface Props {
  rawConfig: string;
  analysis: ConfigAnalysis;
  providerFiles: Record<string, ParsedProviderFile>;
  onOpenAddGroup: () => void;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const StrategyGroupsCard: React.FC<Props> = ({
  rawConfig,
  analysis,
  providerFiles,
  onOpenAddGroup,
  onUpdateConfig,
  onNotify
}) => {
  const { confirm, prompt } = useDialog();
  const providers = useMemo(() => allProviders(analysis), [analysis]);
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];
  const inlineNodes = analysis.inlineNodes;

  const groupOutbounds = useMemo(
    () => outbounds.map((o, idx) => ({ o, idx })).filter(({ o }) => isGroup(o)),
    [outbounds]
  );

  const ambiguousGroups = groupOutbounds.some(({ o }) => !uniqueTag(outbounds, o.tag));
  const [choice, setChoice] = useState<{ index: number; tag: string }>();
  const [childToAdd, setChildToAdd] = useState('');
  // Preserve a unique selection across insertions. Never pick the first of two equal tags.
  const matching = groupOutbounds.filter(({ o }) => o.tag === choice?.tag);
  const selected = matching.find(({ idx }) => idx === choice?.index) ??
    (matching.length === 1 ? matching[0] : groupOutbounds[0]);
  const activeGroup = selected?.o;
  const duplicate = activeGroup && !uniqueTag(outbounds, activeGroup.tag);
  const activeGroupIdx = selected?.idx ?? -1;
  const activeStaticChildren = toStringArray(activeGroup?.outbounds);
  const invalidChildren = activeGroup?.outbounds !== undefined &&
    (!Array.isArray(activeGroup.outbounds) || !activeGroup.outbounds.every(isTag));
  const activePool = useMemo(() => {
    if (!activeGroup) return [];
    const tags = providers.filter(p => isTag(p?.tag) && isGroupUsingProvider(activeGroup, p.tag)).map(p => p.tag);
    const nodes = tags.flatMap((t): ProviderNode[] => providerFiles[t]?.nodes ?? []);
    const members = toStringArray(activeGroup.outbounds);
    return [...nodes, ...inlineNodes.filter(n => members.includes(n.tag))];
  }, [activeGroup, providers, providerFiles, inlineNodes]);

  const regexPreview = useMemo(
    () => (activeGroup ? filterNodesByPattern(activePool, activeGroup.include, activeGroup.exclude) : { matched: [] }),
    [activeGroup, activePool]
  );

  const candidateOutbounds = useMemo(() => {
    const tags = outbounds.map((o) => o?.tag).filter(isTag);
    return Array.from(new Set(tags));
  }, [outbounds]);

  const availableChildrenToAdd = useMemo(
    () => candidateOutbounds.filter((t) => t !== activeGroup?.tag && !activeStaticChildren.includes(t)),
    [candidateOutbounds, activeGroup?.tag, activeStaticChildren]
  );
  const effectiveChildToAdd = availableChildrenToAdd.includes(childToAdd) ? childToAdd : '';

  const updateActiveStaticChildren = (nextList: string[]) => {
    if (activeGroupIdx === -1 || !activeGroup || invalidChildren) return;
    const hasProviders = Boolean(
      activeGroup.use_all_providers ||
      (Array.isArray(activeGroup.providers) && activeGroup.providers.length > 0) ||
      (Array.isArray(activeGroup.outbound_providers) && activeGroup.outbound_providers.length > 0)
    );
    if (nextList.length === 0 && !hasProviders) {
      onNotify('未绑定订阅源的策略组至少须保留一个子出站', false);
      return;
    }
    let next = patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'outbounds'], nextList.length ? nextList : undefined);
    if (typeof activeGroup.default === 'string' && activeGroup.default && !hasProviders && !nextList.includes(activeGroup.default)) {
      next = patchJsonc(next, ['outbounds', activeGroupIdx, 'default'], undefined);
    }
    onUpdateConfig(next);
  };

  const handleRenameActiveGroup = async () => {
    if (!activeGroup || activeGroupIdx === -1) return;
    const nextTag = await prompt({
      title: `重命名策略组「${activeGroup.tag}」`,
      message: '将自动同步更新所有上级策略组、路由及 DNS 中的引用：',
      defaultValue: activeGroup.tag
    });
    if (!nextTag || !nextTag.trim() || nextTag.trim() === activeGroup.tag) return;
    const updated = renameOutboundGroupInConfig(rawConfig, activeGroupIdx, nextTag.trim());
    if (updated === rawConfig) {
      onNotify('名称无变化或与现有出站重名', false);
      return;
    }
    onUpdateConfig(updated);
    setChoice({ index: activeGroupIdx, tag: nextTag.trim() });
    onNotify(`已将策略组重命名为「${nextTag.trim()}」并同步全部引用`);
  };

  const handleDeleteActiveGroup = async () => {
    if (!activeGroup || activeGroupIdx === -1) return;
    const ok = await confirm({
      title: '删除策略组',
      message: `确定删除策略组「${activeGroup.tag}」？\n将自动清理上级策略组及路由中的关联引用。`,
      danger: true,
      confirmLabel: '确认删除'
    });
    if (!ok) return;
    const next = removeOutboundGroupFromConfig(rawConfig, activeGroupIdx);
    if (next === rawConfig) return onNotify('未删除，无法安全清理引用，请检查组成员和兜底出站', false);
    onUpdateConfig(next);
    setChoice(undefined);
    onNotify(`已删除策略组「${activeGroup.tag}」并清理关联引用`);
  };

  const handleSwitchActiveGroupType = (targetType: 'selector' | 'urltest') => {
    if (!activeGroup || activeGroupIdx === -1 || activeGroup.type === targetType) return;
    onUpdateConfig(convertOutboundGroupTypeInConfig(rawConfig, activeGroupIdx, targetType));
    onNotify(
      targetType === 'selector'
        ? `已将「${activeGroup.tag}」转为手动选择 (selector，零自动测速流量)`
        : `已将「${activeGroup.tag}」转为自动测速 (urltest)`
    );
  };

  const handleConvertAllRegionalManual = () => {
    const updated = convertRegionalGroupsToManualInConfig(rawConfig);
    if (updated === rawConfig) {
      onNotify('当前没有带地区正则的 urltest 组，无需转换');
      return;
    }
    onUpdateConfig(updated);
    onNotify('已将所有地区测速组转为手动 selector 并关闭订阅后台定时测速（保留全局自动测速组）');
  };

  const handleAutoGenCountryGroups = (gType: 'selector' | 'urltest') => {
    const allNodeTags = [
      ...inlineNodes.map((n) => n.tag),
      ...Object.values(providerFiles).flatMap((pf) => (pf.nodes || []).map((n) => n.tag))
    ];
    const res = autoGenerateCountryGroupsInConfig(rawConfig, allNodeTags, gType, analysis.primaryProxyTag);
    if (res.createdTags.length === 0) {
      onNotify('未发现尚未创建的地区分组（或当前无对应地区节点）');
      return;
    }
    onUpdateConfig(res.nextConfig);
    onNotify(`已自动扫描节点并创建 ${res.createdTags.length} 个国家分组（${res.createdTags.join(', ')}）`);
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          策略组与正则预览
          <span className="badge badge-muted">{groupOutbounds.length} 组</span>
        </h2>
        <div className="row">
          {outbounds.some((o) => o?.type === 'urltest' && o?.include) && (
            <button className="btn btn-sm" disabled={ambiguousGroups} onClick={handleConvertAllRegionalManual} title="保留全局自动测速组，将所有带地区过滤的测速组转为手动 selector 并关闭订阅后台测速">
              地区组一键改手动（省流）
            </button>
          )}
          <button className="btn btn-sm" disabled={ambiguousGroups} onClick={() => handleAutoGenCountryGroups('selector')} title="扫描节点池自动补齐缺失的国家/地区手动策略组">
            自动生成国家手动组
          </button>
          <button className="btn btn-sm" onClick={onOpenAddGroup}><Plus className="ico-sm" strokeWidth={1.75} />新建策略组</button>
        </div>
      </div>

      <div className="segmented" role="group" aria-label="策略组">
        {groupOutbounds.map(({ o, idx }) => (
          <button
            key={`${o.tag}-${idx}`}
            aria-pressed={idx === activeGroupIdx}
            className={idx === activeGroupIdx ? 'active' : ''}
            onClick={() => { setChoice({ index: idx, tag: o.tag }); setChildToAdd(''); }}
          >
            {o.tag} <span className="muted">({o.type})</span>
          </button>
        ))}
      </div>

      {activeGroup && activeGroupIdx !== -1 && (
        <fieldset className="sub-card" disabled={duplicate}>
          {duplicate && <div role="alert">策略组标签重复，请先在源码中修复后再编辑。</div>}
          <div className="row-between">
            <div className="row">
              <strong>{activeGroup.tag}</strong>
              <div className="segmented">
                <button aria-pressed={activeGroup.type === 'selector'} className={activeGroup.type === 'selector' ? 'active' : ''} onClick={() => handleSwitchActiveGroupType('selector')}>
                  selector（手动选择）
                </button>
                <button aria-pressed={activeGroup.type === 'urltest'} className={activeGroup.type === 'urltest' ? 'active' : ''} onClick={() => handleSwitchActiveGroupType('urltest')}>
                  urltest（自动测速）
                </button>
              </div>
              <span className="badge badge-emerald">正则命中 {regexPreview.matched.length} / {activePool.length}</span>
            </div>
            <div className="row">
              {providers.length > 0 && (
                <label className="check-pill">
                  <input aria-label="引用全部订阅"
                    type="checkbox"
                    checked={Boolean(activeGroup.use_all_providers)}
                    onChange={(e) => {
                      const next = setAllProviders(rawConfig, analysis, activeGroupIdx, e.target.checked);
                      if (next === rawConfig) return onNotify('请先修复重复键或无效的订阅标签', false);
                      onUpdateConfig(next);
                    }}
                  />
                  引用全部订阅 (use_all_providers)
                </label>
              )}
              <button className="btn btn-xs" onClick={() => void handleRenameActiveGroup()}>重命名</button>
              <button className="btn btn-xs btn-rose" onClick={() => void handleDeleteActiveGroup()}>删除此组</button>
            </div>
          </div>

          {providers.length > 0 && !activeGroup.use_all_providers && (
            <div className="field">
              <label>此策略组引用的指定订阅源（可单独勾选部分机场订阅）</label>
              <div className="chip-list">
                {providers.filter((p) => isTag(p?.tag) && typeof p.type === 'string').map((p, i) => {
                  const bound = isGroupUsingProvider(activeGroup, String(p.tag));
                  return (
                    <label key={i} className="check-pill">
                      <input aria-label={p.tag}
                        type="checkbox"
                        checked={bound}
                        onChange={(e) => {
                          if (!uniqueTag(providers, p.tag)) {
                            onNotify('订阅标签重复，无法更改挂载', false);
                            return;
                          }
                          const next = setProviderGroupBinding(rawConfig, p.tag, activeGroup.tag, e.target.checked);
                          if (next === rawConfig) return onNotify('未更改，请检查策略组能否保留有效成员', false);
                          onUpdateConfig(next);
                          onNotify(e.target.checked ? `已挂载订阅「${p.tag}」` : `已取消挂载订阅「${p.tag}」`);
                        }}
                      />
                      <span>{p.tag}</span>
                      <span className="muted mono">({p.type})</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid-2">
            <div className="field">
              <label>包含正则 (include，兼容 Go (?i))</label>
              <input aria-label="包含正则"
                className="input mono"
                value={activeGroup.include || ''}
                placeholder="(?i)香港|HK"
                onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'include'], e.target.value || undefined))}
              />
            </div>
            <div className="field">
              <label>排除正则 (exclude)</label>
              <input aria-label="排除正则"
                className="input mono"
                value={activeGroup.exclude || ''}
                placeholder="(?i)官网|到期|剩余|限速"
                onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'exclude'], e.target.value || undefined))}
              />
            </div>
          </div>

          {activeGroup.type === 'selector' ? (
            <div className="grid-2">
              <div className="field">
                <label>默认选中子出站 (default，可选)</label>
                <select aria-label="默认选中子出站"
                  className="select mono"
                  value={activeGroup.default || ''}
                  onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'default'], e.target.value || undefined))}
                >
                  <option value="">（默认首个 / 记忆上次选择）</option>
                  {activeStaticChildren.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="field">
                <label>切换连接行为</label>
                <label className="check-pill">
                  <input aria-label="切换节点时立即中断旧长连接"
                    type="checkbox"
                    checked={Boolean(activeGroup.interrupt_exist_connections)}
                    onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, 'interrupt_exist_connections'], e.target.checked))}
                  />
                  切换节点时立即中断旧长连接 (interrupt_exist_connections)
                </label>
              </div>
            </div>
          ) : (
            <StrategyProbe key={activeGroup.tag} activeGroup={activeGroup}
              update={(field, value) => onUpdateConfig(patchJsonc(rawConfig, ['outbounds', activeGroupIdx, field], value))} />
          )}

          <div className="field">
            <label>静态子策略组 / 内联出站列表 (outbounds: {activeStaticChildren.length} 项)</label>
            {invalidChildren && <span role="alert" className="muted">子出站列表含无效成员，请在源码中修复。</span>}
            {!invalidChildren && availableChildrenToAdd.length > 0 && (
              <div className="row">
                <select aria-label="添加子出站或子组" className="select mono w-auto input-compact" value={effectiveChildToAdd} onChange={(e) => setChildToAdd(e.target.value)}>
                  <option value="">添加子出站 / 子组…</option>
                  {availableChildrenToAdd.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <button
                  className="btn btn-xs"
                  disabled={!effectiveChildToAdd}
                  onClick={() => {
                    if (effectiveChildToAdd) {
                      updateActiveStaticChildren([...activeStaticChildren, effectiveChildToAdd]);
                      setChildToAdd('');
                    }
                  }}
                >
                  <Plus className="ico-sm" strokeWidth={1.75} />加入
                </button>
              </div>
            )}
            {!invalidChildren && activeStaticChildren.length > 0 && (
              <div className="chip-list">
                {activeStaticChildren.map((child, cIdx) => (
                  <span key={child} className="chip mono">
                    {cIdx > 0 && (
                      <button
                        title="前移"
                        onClick={() => {
                          const copy = [...activeStaticChildren];
                          [copy[cIdx - 1], copy[cIdx]] = [copy[cIdx], copy[cIdx - 1]];
                          updateActiveStaticChildren(copy);
                        }}
                      >
                        <ArrowLeft className="ico-sm" strokeWidth={1.75} />
                      </button>
                    )}
                    <span>{child}</span>
                    <button title="移除" onClick={() => updateActiveStaticChildren(activeStaticChildren.filter((_, i) => i !== cIdx))}><X className="ico-sm" strokeWidth={1.75} /></button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {regexPreview.error ? (
            <div className="badge badge-rose">{regexPreview.error}</div>
          ) : (
            <div className="chip-list">
              {regexPreview.matched.slice(0, 28).map((n) => (
                <span key={n.tag} className="chip">
                  <span>{n.tag}</span>
                  <span className="muted mono">{n.type}</span>
                </span>
              ))}
              {regexPreview.matched.length > 28 && <span className="badge badge-muted">… +{regexPreview.matched.length - 28}</span>}
              {regexPreview.matched.length === 0 && <span className="muted">当前订阅节点池无正则匹配项（上方静态子出站仍正常生效）</span>}
            </div>
          )}
        </fieldset>
      )}
    </div>
  );
};
