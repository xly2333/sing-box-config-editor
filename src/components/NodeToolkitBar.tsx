import { exportShareSubscription, exportShareUri } from '../core/subConvert';
import { Plus } from 'lucide-react';
import React, { useState } from 'react';
import {
  applyBatchNodeOperator,
  NODE_PROTOCOL_TEMPLATES,
  type NodeBatchOp,
  type ProtocolTemplateId
} from '../core/nodeOps';

interface Props {
  title: string;
  nodes: Record<string, any>[];
  detourCandidates: string[];
  disabled?: boolean;
  onReplaceAllNodes: (nextNodes: Record<string, any>[], renameMap?: Record<string, string>) => void | boolean | Promise<boolean>;
  onCreateTemplateNode: (tplNode: Record<string, any>) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const NodeToolkitBar: React.FC<Props> = ({
  title,
  disabled,
  nodes,
  detourCandidates,
  onReplaceAllNodes,
  onCreateTemplateNode,
  onNotify
}) => {
  const [tplId, setTplId] = useState<ProtocolTemplateId>('vless-reality');
  const [showBatch, setShowBatch] = useState(false);
  const [rxFrom, setRxFrom] = useState('');
  const [rxTo, setRxTo] = useState('');
  const [delRx, setDelRx] = useState('(?i)官网|到期|剩余|流量|限速');
  const [detourTag, setDetourTag] = useState('');
  const [exportPreview, setExportPreview] = useState<string | null>(null);

  const runOp = async (op: NodeBatchOp, label: string) => {
    if (nodes.length === 0) {
      onNotify('当前列表暂无节点可操作', false);
      return;
    }
    const res = applyBatchNodeOperator(nodes, op);
    if (res.error) {
      onNotify(res.error, false);
      return;
    }
    if (res.changed === 0) {
      onNotify(`${label}：无匹配或无需变更`);
      return;
    }
    if (disabled || await onReplaceAllNodes(res.nodes, res.renameMap) === false) return;
    onNotify(`${label}完成（共处理 ${res.changed} 个节点）`);
  };

  const handleExport = async (asBase64: boolean) => {
    const link = !asBase64 && nodes.length === 1 ? exportShareUri(nodes[0]) : null;
    const res = link ? { count: 1, text: link } : exportShareSubscription(nodes, asBase64);
    if (!res.count || !res.text) {
      onNotify('暂无可导出为标准 URI 的节点', false);
      return;
    }
    setExportPreview(res.text);
    try {
      if (!navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(res.text);
      onNotify(`已导出并复制 ${res.count} 个节点的${asBase64 ? ' Base64 订阅' : '分享链接'}`);
    } catch {
      onNotify('剪贴板复制失败，请在下方文本框手动复制', false);
    }
  };

  return (
    <div className="sub-card" style={{ gap: 8 }}>
      <div className="row-between">
        <div className="row">
          <span className="muted">{title}：</span>
          <select aria-label="节点模板"
            className="select mono w-auto input-compact"
            value={tplId}
            onChange={(e) => setTplId(e.target.value as ProtocolTemplateId)}
          >
            {NODE_PROTOCOL_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-xs"
            disabled={disabled}
            onClick={() => {
              const hit = NODE_PROTOCOL_TEMPLATES.find((t) => t.id === tplId) || NODE_PROTOCOL_TEMPLATES[0];
              onCreateTemplateNode(hit.create());
            }}
          >
            <Plus className="ico-sm" strokeWidth={1.75} />按协议模板新建
          </button>
        </div>

        <div className="row">
          {nodes.length > 0 && (
            <>
              <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => runOp({ kind: 'add-flag' }, '智能加国旗 Emoji')}>
                加国旗
              </button>
              <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => runOp({ kind: 'strip-flag' }, '移除国旗 Emoji')}>
                去国旗
              </button>
              <button
                type="button"
                className="btn btn-xs"
                title="当 DNS 屏蔽 HTTPS/SVCB 记录时，剥离节点 tls.ech 可防止握手失败"
                disabled={disabled} onClick={() => runOp({ kind: 'strip-ech' }, '剥离节点 tls.ech')}
              >
                去 ECH
              </button>
              <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => runOp({ kind: 'sort-name' }, '按名称排序')}>
                排序
              </button>
              <button type="button" className="btn btn-xs" onClick={() => void handleExport(false)}>
                导出链接
              </button>
              <button type="button" className="btn btn-xs" onClick={() => void handleExport(true)}>
                导出 Base64
              </button>
              <button type="button" className="btn btn-xs" onClick={() => setShowBatch((v) => !v)}>
                {showBatch ? '收起高级算子' : 'Sub-Store 批量算子'}
              </button>
            </>
          )}
        </div>
      </div>

      {showBatch && nodes.length > 0 && (
        <div className="grid-3" style={{ marginTop: 4 }}>
          <div className="field">
            <label>正则重命名节点 (Find → Replace)</label>
            <div className="row">
              <input aria-label="节点名称匹配正则" className="input mono" style={{ flex: 1, padding: '4px 8px' }} placeholder="匹配正则 (如 (?i)专线)" value={rxFrom} onChange={(e) => setRxFrom(e.target.value)} />
              <input aria-label="替换为" className="input mono" style={{ width: 95, padding: '4px 8px' }} placeholder="替换为" value={rxTo} onChange={(e) => setRxTo(e.target.value)} />
              <button type="button" className="btn btn-xs" disabled={disabled || !rxFrom.trim()} onClick={() => runOp({ kind: 'regex-rename', pattern: rxFrom.trim(), replacement: rxTo }, '正则重命名')}>
                执行
              </button>
            </div>
          </div>

          <div className="field">
            <label>正则批量剔除无用节点</label>
            <div className="row">
              <input aria-label="删除节点匹配正则" className="input mono" style={{ flex: 1, padding: '4px 8px' }} value={delRx} onChange={(e) => setDelRx(e.target.value)} />
              <button type="button" className="btn btn-xs btn-rose" disabled={disabled || !delRx.trim()} onClick={() => runOp({ kind: 'regex-delete', pattern: delRx.trim() }, '正则剔除节点')}>
                剔除
              </button>
            </div>
          </div>

          <div className="field">
            <label>批量链式代理前置 (detour)</label>
            <div className="row">
              <select aria-label="节点前置出站" className="select mono" style={{ flex: 1, padding: '4px 8px' }} value={detourTag} onChange={(e) => setDetourTag(e.target.value)}>
                <option value="">（清空 detour 直连拨号）</option>
                {detourCandidates.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => runOp({ kind: 'set-detour', detour: detourTag }, detourTag ? `批量设置 detour → ${detourTag}` : '批量清空 detour')}>
                应用
              </button>
            </div>
          </div>
        </div>
      )}

      {exportPreview !== null && (
        <div className="field" style={{ marginTop: 4 }}>
          <div className="row-between">
            <label>导出的分享链接 / Base64 订阅文本</label>
            <button type="button" className="btn btn-xs" onClick={() => setExportPreview(null)}>关闭预览</button>
          </div>
          <textarea aria-label="节点导出预览" className="textarea mono" style={{ minHeight: 82 }} readOnly value={exportPreview} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
    </div>
  );
};
