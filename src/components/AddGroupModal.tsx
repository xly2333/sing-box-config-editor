import { X } from 'lucide-react';
import { useModalFocus } from './modalFocus';
import React, { useState } from 'react';
import { DEFAULT_EXCLUDE } from '../core/presets';

interface GroupProps {
  providerTags: string[];
  providerFieldKey?: 'providers' | 'outbound_providers';
  candidateOutbounds: string[];
  inlineNodeTags?: string[];
  directTag?: string;
  onClose: () => void;
  onSubmit: (group: Record<string, any>) => void;
}

export const AddGroupModal: React.FC<GroupProps> = ({
  providerTags,
  providerFieldKey = 'providers',
  candidateOutbounds,
  inlineNodeTags = [],
  directTag,
  onClose,
  onSubmit
}) => {
  const hasProviders = providerTags.length > 0;
  const [tag, setTag] = useState('');
  const [type, setType] = useState<'selector' | 'urltest'>('urltest');
  const [useAll, setUseAll] = useState(hasProviders);
  const [pickedProvs, setPickedProvs] = useState<string[]>(providerTags);
  const [pickedObs, setPickedObs] = useState<string[]>(() => {
    if (hasProviders) return [];
    if (inlineNodeTags.length > 0) return inlineNodeTags.slice(0, 12);
    return directTag && candidateOutbounds.includes(directTag) ? [directTag] : [];
  });
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState(DEFAULT_EXCLUDE);

  const toggleProv = (p: string) => setPickedProvs((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  const toggleOb = (o: string) => setPickedObs((prev) => (prev.includes(o) ? prev.filter((x) => x !== o) : [...prev, o]));

  const dialog = useModalFocus('新建策略组', onClose);

  const cleanTag = tag.trim();
  const isDupTag = Boolean(cleanTag) && candidateOutbounds.includes(cleanTag);

  const hasMember = pickedObs.some(t => candidateOutbounds.includes(t))
    || (hasProviders && (useAll || pickedProvs.some(t => providerTags.includes(t))));
  const submit = () => {
    if (!cleanTag || isDupTag || !hasMember) return;
    const g: Record<string, any> = { type, tag: cleanTag };
    if (pickedObs.length > 0) g.outbounds = pickedObs.filter(t => candidateOutbounds.includes(t));
    if (hasProviders) {
      if (useAll) g.use_all_providers = true;
      else if (pickedProvs.length > 0) g[providerFieldKey] = pickedProvs.filter(t => providerTags.includes(t));
    }
    if ((useAll || pickedProvs.length > 0) && include.trim()) g.include = include.trim();
    if ((useAll || pickedProvs.length > 0) && exclude.trim()) g.exclude = exclude.trim();
    if (type === 'urltest') {
      g.url = 'https://www.gstatic.com/generate_204';
      g.interval = '10m';
      g.tolerance = 50;
    }
    onSubmit(g);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div {...dialog} className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">新建策略组</h3><button className="btn btn-xs" aria-label="关闭" onClick={onClose}><X className="ico-sm" strokeWidth={1.75} /></button></div>
        <div className="grid-2">
          <div className="field">
            <label>策略组名称 (tag)</label>
            <input aria-label="策略组名称" className="input" placeholder="如 Japan / IPv6-Auto" value={tag} onChange={(e) => setTag(e.target.value)} />
            {isDupTag && <span style={{ color: 'var(--rose)' }}>已存在同名出站或策略组</span>}
          </div>
          <div className="field">
            <label>类型</label>
            <select aria-label="策略组类型" className="select" value={type} onChange={(e) => setType(e.target.value as 'selector' | 'urltest')}>
              <option value="urltest">urltest（自动测速）</option>
              <option value="selector">selector（手动切换）</option>
            </select>
          </div>
        </div>
        {hasProviders && (
          <>
            <label className="check-pill"><input type="checkbox" checked={useAll} onChange={(e) => setUseAll(e.target.checked)} />引用全部订阅源 (use_all_providers)</label>
            {!useAll && (
              <div className="row">{providerTags.map((p) => <label key={p} className="check-pill"><input type="checkbox" checked={pickedProvs.includes(p)} onChange={() => toggleProv(p)} />{p}</label>)}</div>
            )}
            <div className="grid-2">
              <div className="field"><label>包含正则 (include)</label><input aria-label="包含正则" className="input mono" placeholder="(?i)日本|JP|Tokyo" value={include} onChange={(e) => setInclude(e.target.value)} /></div>
              <div className="field"><label>排除正则 (exclude)</label><input aria-label="排除正则" className="input mono" value={exclude} onChange={(e) => setExclude(e.target.value)} /></div>
            </div>
          </>
        )}
        {candidateOutbounds.length > 0 && (
          <div className="field">
            <label>引用内联节点 / 子策略组 (outbounds，已选 {pickedObs.length})</label>
            <div className="chip-list" style={{ maxHeight: 150, overflowY: 'auto' }}>
              {candidateOutbounds.map((o) => (
                <label key={o} className="check-pill">
                  <input type="checkbox" checked={pickedObs.includes(o)} onChange={() => toggleOb(o)} />
                  {o}
                </label>
              ))}
            </div>
          </div>
        )}
        {!hasMember && <div role="alert" className="muted">至少选择一个已有出站或订阅源。</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" onClick={onClose}>取消</button>
          <button className="btn btn-primary btn-sm" disabled={!cleanTag || isDupTag || !hasMember} onClick={submit}>确认创建</button>
        </div>
      </div>
    </div>
  );
};
