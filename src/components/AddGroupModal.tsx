import React, { useState } from 'react';

interface GroupProps {
  providerTags: string[];
  onClose: () => void;
  onSubmit: (group: Record<string, any>) => void;
}

export const AddGroupModal: React.FC<GroupProps> = ({ providerTags, onClose, onSubmit }) => {
  const [tag, setTag] = useState('');
  const [type, setType] = useState<'selector' | 'urltest'>('urltest');
  const [useAll, setUseAll] = useState(true);
  const [picked, setPicked] = useState<string[]>(providerTags);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('(?i)剩余|到期|官网|重置');
  const toggle = (p: string) => setPicked((prev) => prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]);

  const submit = () => {
    if (!tag.trim()) return;
    const g: Record<string, any> = { type, tag: tag.trim() };
    if (useAll) g.use_all_providers = true; else if (picked.length) g.providers = picked;
    if (include.trim()) g.include = include.trim();
    if (exclude.trim()) g.exclude = exclude.trim();
    if (type === 'urltest') { g.interval = '5m'; g.tolerance = 50; }
    onSubmit(g);
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h3 className="card-title">新建策略组</h3><button className="btn btn-xs" onClick={onClose}>✕</button></div>
        <div className="grid-2">
          <div className="field"><label>策略组名称 (tag)</label><input className="input" placeholder="如 🇯🇵 日本自动" value={tag} onChange={(e) => setTag(e.target.value)} /></div>
          <div className="field"><label>类型</label><select className="select" value={type} onChange={(e) => setType(e.target.value as any)}><option value="urltest">urltest（自动测速）</option><option value="selector">selector（手动切换）</option></select></div>
        </div>
        <label className="check-pill"><input type="checkbox" checked={useAll} onChange={(e) => setUseAll(e.target.checked)} />引用全部订阅源 (use_all_providers)</label>
        {!useAll && <div className="row">{providerTags.map((p) => <label key={p} className="check-pill"><input type="checkbox" checked={picked.includes(p)} onChange={() => toggle(p)} />{p}</label>)}</div>}
        <div className="grid-2">
          <div className="field"><label>包含正则 (include)</label><input className="input mono" placeholder="(?i)日本|JP|Tokyo" value={include} onChange={(e) => setInclude(e.target.value)} /></div>
          <div className="field"><label>排除正则 (exclude)</label><input className="input mono" value={exclude} onChange={(e) => setExclude(e.target.value)} /></div>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn btn-sm" onClick={onClose}>取消</button>
          <button className="btn btn-primary btn-sm" disabled={!tag.trim()} onClick={submit}>确认创建</button>
        </div>
      </div>
    </div>
  );
};
