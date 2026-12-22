import React, { useEffect, useState } from 'react';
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
  directTag = 'direct',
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
    return [];
  });
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState(DEFAULT_EXCLUDE);

  const toggleProv = (p: string) => setPickedProvs((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  const toggleOb = (o: string) => setPickedObs((prev) => (prev.includes(o) ? prev.filter((x) => x !== o) : [...prev, o]));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cleanTag = tag.trim();
  const isDupTag = Boolean(cleanTag) && candidateOutbounds.includes(cleanTag);

  const submit = () => {
    if (!cleanTag || isDupTag) return;
    const g: Record<string, any> = { type, tag: cleanTag };
    if (pickedObs.length > 0) g.outbounds = pickedObs;
    if (hasProviders) {
      if (useAll) g.use_all_providers = true;
      else if (pickedProvs.length > 0) g[providerFieldKey] = pickedProvs;
    }
    if ((useAll || pickedProvs.length > 0) && include.trim()) g.include = include.trim();
    if ((useAll || pickedProvs.length > 0) && exclude.trim()) g.exclude = exclude.trim();
    if (type === 'urltest') {
      g.url = 'https://www.gstatic.com/generate_204';
      g.interval = '10m';
      g.tolerance = 50;
    }
    if (!g.use_all_providers && !g[providerFieldKey] && (!g.outbounds || g.outbounds.length === 0)) {
      g.outbounds = [directTag || candidateOutbounds[0] || 'direct'];
    }
    onSubmit(g);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">新建策略组</h3><button className="btn btn-xs" onClick={onClose}>✕</button></div>
        <div className="grid-2">
          <div className="field">
            <label>策略组名称 (tag)</label>
            <input className="input" placeholder="如 Japan / IPv6-Auto" value={tag} onChange={(e) => setTag(e.target.value)} />
            {isDupTag && <span style={{ color: 'var(--rose)' }}>已存在同名出站或策略组</span>}
          </div>
          <div className="field">
            <label>类型</label>
            <select className="select" value={type} onChange={(e) => setType(e.target.value as 'selector' | 'urltest')}>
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
              <div className="field"><label>包含正则 (include)</label><input className="input mono" placeholder="(?i)日本|JP|Tokyo" value={include} onChange={(e) => setInclude(e.target.value)} /></div>
              <div className="field"><label>排除正则 (exclude)</label><input className="input mono" value={exclude} onChange={(e) => setExclude(e.target.value)} /></div>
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
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" onClick={onClose}>取消</button>
          <button className="btn btn-primary btn-sm" disabled={!cleanTag || isDupTag} onClick={submit}>确认创建</button>
        </div>
      </div>
    </div>
  );
};
