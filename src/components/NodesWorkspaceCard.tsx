import { Plus } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { addInlineNodesToConfig, batchUpdateInlineNodesInConfig, removeInlineNodeFromConfig, updateInlineNodeInConfig } from '../core/configOps';
import { convertAnyInputToNodes } from '../core/subConvert';
import { outboundTags } from '../core/outboundTypes';
import { isGroup, isTag, allProviders, uniqueTag } from './providerPaths';
import { useLocalProvider, type ProviderFiles } from './providerLocal';
import type { ConfigAnalysis } from '../core/types';
import { useDialog } from './DialogProvider';
import { EditNodeModal } from './EditNodeModal';
import { NodeToolkitBar } from './NodeToolkitBar';

interface Props extends ProviderFiles {
  rawConfig: string;
  analysis: ConfigAnalysis;
  fetchingInline: boolean;
  onOpenAddProv: () => void;
  onUpdateConfig: (updater: string | ((prev: string) => string)) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const NodesWorkspaceCard: React.FC<Props> = props => {
  const { rawConfig, analysis, fetchingInline, onOpenAddProv, onUpdateConfig, onNotify } = props;
  const { confirm } = useDialog();
  const providers = allProviders(analysis);
  const outbounds: any[] = Array.isArray(analysis.parsed?.outbounds) ? analysis.parsed.outbounds : [];
  const inlineNodes = useMemo(() => {
    const byObject = new Map(analysis.inlineNodes.map(node => [node.raw, node]));
    return outbounds.flatMap((raw, index) => {
      const node = byObject.get(raw);
      return node ? [{ ...node, index }] : [];
    });
  }, [analysis.inlineNodes, outbounds]);
  const groupOutbounds = useMemo(
    () => outbounds.filter(o => isGroup(o) && uniqueTag(outbounds, o.tag)),
    [outbounds]
  );

  const localProviders = providers.filter((p) => p?.type === 'local' && isTag(p.tag));
  const [localChoice, setLocalChoice] = useState('');
  const localProvider = localProviders.find((p) => p.tag === localChoice) || localProviders[0];
  const { localProvTag, localProvPath, localNodes, reason, saving, saveLocal } = useLocalProvider(props, localProvider);
  const localDisabled = !!reason || saving;
  const taken = [...outboundTags(analysis.parsed)];

  const [shareText, setShareText] = useState('');
  const [importTarget, setImportTarget] = useState<'inline' | 'local-provider'>(() =>
    localProviders.length > 0 ? 'local-provider' : 'inline'
  );
  const effectiveImportTarget = localProviders.length === 0 ? 'inline' : importTarget;
  const [selection, setSelection] = useState<string[] | null>(null);
  const groupTags = groupOutbounds.map(o => o.tag as string);
  const primary = analysis.primaryProxyTag;
  const attachGroupTags = selection === null
    ? primary && groupTags.includes(primary) ? [primary] : groupTags.slice(0, 1)
    : selection.filter(t => groupTags.includes(t));
  const [inlineFilter, setInlineFilter] = useState('');

  const [editLocalIdx, setEditLocalIdx] = useState<number | null>(null);
  const [editingInlineNode, setEditingInlineNode] = useState<(typeof inlineNodes)[number] & { snapshot: string }>();
  const [creatingInlineNode, setCreatingInlineNode] = useState<Record<string, any> | null>(null);
  const [creatingLocalNode, setCreatingLocalNode] = useState<Record<string, any> | null>(null);

  const candidateOutbounds = useMemo(
    () => Array.from(new Set(outbounds.map((o) => o?.tag).filter(isTag))),
    [outbounds]
  );

  const filteredInlineNodes = useMemo(() => {
    const kw = inlineFilter.trim().toLowerCase();
    if (!kw) return inlineNodes;
    return inlineNodes.filter(
      (n) =>
        n.tag.toLowerCase().includes(kw) ||
        n.type.toLowerCase().includes(kw) ||
        String(n.server || '').toLowerCase().includes(kw)
    );
  }, [inlineNodes, inlineFilter]);

  const toggleAttachGroup = (g: string) =>
    setSelection(attachGroupTags.includes(g) ? attachGroupTags.filter(t => t !== g) : [...attachGroupTags, g]);

  const handleBulkImport = async () => {
    const res = convertAnyInputToNodes(shareText);
    if (res.outbounds.length === 0) {
      onNotify('未解析出有效节点（支持分享链接 / Base64 / Clash YAML / Xray JSON / SIP008 / sing-box JSON）', false);
      return;
    }
    if (effectiveImportTarget === 'inline') {
      const targetGroups = attachGroupTags;
      onUpdateConfig((prev) => addInlineNodesToConfig(prev, res.outbounds, targetGroups));
      setShareText('');
      onNotify(`已向 outbounds 导入 ${res.outbounds.length} 个内联节点 (${res.format})${targetGroups.length ? `，并挂载到 ${targetGroups.join(', ')}` : ''}`);
    } else {
      if (await saveLocal([...localNodes.map(n => n.raw), ...res.outbounds])) {
        setShareText(prev => prev === shareText ? '' : prev);
        onNotify(`已向本地 Provider 导入 ${res.outbounds.length} 个节点`);
      }
    }
  };

  const handleReplaceAllInlineNodes = (nextProxyNodes: Record<string, any>[], renameMap?: Record<string, string>) => {
    const oldTags = inlineNodes.map((n) => n.tag);
    if (oldTags.some(tag => !uniqueTag(outbounds, tag))) {
      onNotify('节点标签重复，请先在源码中修复', false);
      return false;
    }
    const updated = batchUpdateInlineNodesInConfig(rawConfig, oldTags, nextProxyNodes, renameMap);
    if (updated === rawConfig) { onNotify('批量修改未生效，请检查组引用', false); return false; }
    onUpdateConfig(updated);
    return true;
  };

  const handleDeleteLocalNode = async (idx: number, tag: string) => {
    const ok = await confirm({
      title: '删除本地节点',
      message: `确定从 ${localProvPath} 中删除节点「${tag}」？`,
      danger: true,
      confirmLabel: '确认删除'
    });
    if (!ok) return;
    await saveLocal(localNodes.filter((_, i) => i !== idx).map((x) => x.raw));
  };

  const handleDeleteInlineNode = async (index: number, tag: string) => {
    if (outbounds[index]?.tag !== tag || !uniqueTag(outbounds, tag)) return onNotify('节点标签重复，无法安全删除', false);
    const ok = await confirm({
      title: '删除内联节点',
      message: `确定删除内联节点「${tag}」？\n将自动清理所有策略组中的引用。`,
      danger: true,
      confirmLabel: '确认删除'
    });
    if (!ok) return;
    const next = removeInlineNodeFromConfig(rawConfig, tag);
    if (next === rawConfig) return onNotify('无法安全删除节点，请先检查组引用和兜底出站', false);
    onUpdateConfig(next);
    onNotify(`已移除内联节点「${tag}」`);
  };

  return (
    <>
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">多格式节点批量导入</h2>
          <div className="segmented">
            <button aria-pressed={effectiveImportTarget === 'inline'} className={effectiveImportTarget === 'inline' ? 'active' : ''} onClick={() => setImportTarget('inline')}>
              写入内联 outbounds
            </button>
            {localProviders.length > 0 && (
              <button aria-pressed={effectiveImportTarget === 'local-provider'} className={effectiveImportTarget === 'local-provider' ? 'active' : ''} onClick={() => setImportTarget('local-provider')}>
                写入本地 Provider ({localProvPath || '路径未配置'})
              </button>
            )}
          </div>
        </div>

        {effectiveImportTarget === 'local-provider' && reason &&
          <div role="alert" className="muted">只读 · {reason}</div>}
        <div className="field">
          <label>粘贴节点分享链接（hy2 / vless / vmess / ss / trojan / anytls / tuic / wg / socks）、Base64、Clash YAML、SIP008 或 Xray outbounds</label>
          <textarea aria-label="批量导入节点内容"
            className="textarea mono"
            placeholder="每行一条分享链接，或直接粘贴整段 Base64 / Clash proxies YAML…"
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
          />
        </div>

        {effectiveImportTarget === 'inline' && groupOutbounds.length > 0 && (
          <div className="row">
            <span className="muted">自动加入策略组：</span>
            {groupOutbounds.map((o) => (
              <label key={o.tag} className="check-pill">
                <input type="checkbox" checked={attachGroupTags.includes(o.tag)} onChange={() => toggleAttachGroup(o.tag)} />
                {o.tag}
              </label>
            ))}
          </div>
        )}

        <div className="row">
          <button className="btn btn-primary btn-sm" disabled={!shareText.trim() || (effectiveImportTarget === 'local-provider' && localDisabled)} onClick={() => void handleBulkImport()}>
            解析并导入节点
          </button>
        </div>
      </div>

      {(inlineNodes.length > 0 || providers.length === 0) && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              内联出站节点（outbounds 直写节点）
              <span className="badge badge-sky">{inlineNodes.length} 个</span>
            </h2>
            <div className="row">
              {inlineNodes.length > 4 && (
                <input aria-label="筛选内联节点"
                  className="input mono w-auto input-compact"
                  placeholder="搜索节点名 / 协议 / 服务器…"
                  value={inlineFilter}
                  onChange={(e) => setInlineFilter(e.target.value)}
                />
              )}
              <button className="btn btn-sm" disabled={fetchingInline} onClick={onOpenAddProv}>
                {!fetchingInline && <Plus className="ico-sm" strokeWidth={1.75} />}{fetchingInline ? '拉取中…' : '从远程订阅拉取'}
              </button>
            </div>
          </div>

          <NodeToolkitBar
            title="内联节点工具箱"
            nodes={inlineNodes.map((n) => n.raw as Record<string, any>)}
            detourCandidates={candidateOutbounds}
            onReplaceAllNodes={handleReplaceAllInlineNodes}
            onCreateTemplateNode={(tpl) => setCreatingInlineNode(tpl)}
            onNotify={onNotify}
          />

          {filteredInlineNodes.length === 0 ? (
            <div className="muted">当前配置暂无内联代理节点（可通过上方粘贴导入、按协议模板新建，或从远程 URL 拉取转换）。</div>
          ) : (
            <div className="grid-2">
              {filteredInlineNodes.slice(0, 80).map((n) => (
                <div key={`${n.tag}-${n.index}`} className="sub-card">
                  <div className="row-between">
                    <div className="row">
                      <strong>{n.tag}</strong>
                      <span className="badge badge-muted mono">{n.type}</span>
                    </div>
                    <div className="row">
                      <button className="btn btn-xs" onClick={() => setEditingInlineNode({ ...n, snapshot: rawConfig })}>编辑</button>
                      <button className="btn btn-xs btn-rose" onClick={() => void handleDeleteInlineNode(n.index, n.tag)}>删除</button>
                    </div>
                  </div>
                  <div className="muted mono">{n.server || '-'}{n.server_port ? `:${n.server_port}` : ''}</div>
                </div>
              ))}
              {filteredInlineNodes.length > 80 && (
                <div className="muted">已展示前 80 / {filteredInlineNodes.length} 个匹配节点，请输入关键词筛选。</div>
              )}
            </div>
          )}
        </div>
      )}

      {localProviders.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">
              本地 Provider 自建节点 ({localProvPath || '路径未配置'})
              <span className="badge badge-emerald">{localNodes.length} 个</span>
            </h2>
            {localProviders.length > 1 && (
              <select aria-label="本地 Provider" className="select w-auto input-compact" disabled={saving} value={localProvTag} onChange={(e) => setLocalChoice(e.target.value)}>
                {localProviders.map((lp, i) => <option key={i} disabled={!uniqueTag(providers, lp.tag)} value={lp.tag}>{lp.tag}</option>)}
              </select>
            )}
          </div>

          {reason && effectiveImportTarget !== 'local-provider' && <div role="alert" className="muted">只读 · {reason}</div>}
          <NodeToolkitBar
            key={JSON.stringify([props.workspaceEpoch, localProvTag, localProvPath])}
            disabled={localDisabled}
            title={`本地节点工具箱 (${localProvTag})`}
            nodes={localNodes.map((n) => n.raw as Record<string, any>)}
            detourCandidates={candidateOutbounds}
            onReplaceAllNodes={saveLocal}
            onCreateTemplateNode={(tpl) => setCreatingLocalNode(tpl)}
            onNotify={onNotify}
          />

          <div className="grid-2">
            {localNodes.map((n, idx) => (
              <div key={`${n.tag}-${idx}`} className="sub-card">
                <div className="row-between">
                  <strong>{n.tag}</strong>
                  <div className="row">
                    <button className="btn btn-xs" disabled={localDisabled} onClick={() => setEditLocalIdx(idx)}>编辑</button>
                    <button
                      className="btn btn-xs btn-rose"
                      disabled={localDisabled} onClick={() => void handleDeleteLocalNode(idx, n.tag)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                <div className="muted mono">{n.type} · {n.server}:{n.server_port}</div>
              </div>
            ))}
            {localNodes.length === 0 && <div className="muted">暂无本地自建节点</div>}
          </div>
        </div>
      )}

      {editLocalIdx !== null && localNodes[editLocalIdx] && (
        <EditNodeModal
          node={localNodes[editLocalIdx].raw}
          saving={saving}
          reservedTags={localNodes.filter((_, i) => i !== editLocalIdx).map(n => n.tag)}
          onClose={() => setEditLocalIdx(null)}
          onSave={async (updated) => {
            const next = localNodes.map((n, i) => (i === editLocalIdx ? updated : n.raw));
            if (await saveLocal(next)) setEditLocalIdx(null);
          }}
        />
      )}
      {editingInlineNode && (
        <EditNodeModal
          node={editingInlineNode.raw}
          reservedTags={taken.filter(t => t !== editingInlineNode.tag)}
          onClose={() => setEditingInlineNode(undefined)}
          onSave={(updated) => {
            if (rawConfig !== editingInlineNode.snapshot || outbounds[editingInlineNode.index]?.tag !== editingInlineNode.tag ||
              !uniqueTag(outbounds, editingInlineNode.tag)) {
              return onNotify('节点标签重复或节点已变更，无法安全保存', false);
            }
            const oldTag = editingInlineNode.tag;
            const next = updateInlineNodeInConfig(rawConfig, oldTag, updated);
            if (next === rawConfig && updated.tag !== oldTag) return onNotify('重命名未生效，请检查名称', false);
            onUpdateConfig(next);
            setEditingInlineNode(undefined);
            onNotify(`已更新内联节点「${updated.tag}」（记得点右上角保存）`);
          }}
        />
      )}
      {creatingInlineNode && (
        <EditNodeModal
          node={creatingInlineNode}
          reservedTags={taken}
          onClose={() => setCreatingInlineNode(null)}
          onSave={(created) => {
            setCreatingInlineNode(null);
            const attach = attachGroupTags;
            onUpdateConfig(addInlineNodesToConfig(rawConfig, [created], attach));
            onNotify(`已新建内联节点「${created.tag}」${attach.length ? `并挂载到 ${attach.join(', ')}` : ''}`);
          }}
        />
      )}
      {creatingLocalNode && (
        <EditNodeModal
          node={creatingLocalNode}
          saving={saving}
          reservedTags={localNodes.map(n => n.tag)}
          onClose={() => setCreatingLocalNode(null)}
          onSave={async (created) => {
            if (await saveLocal([...localNodes.map(n => n.raw), created])) setCreatingLocalNode(null);
          }}
        />
      )}
    </>
  );
};
