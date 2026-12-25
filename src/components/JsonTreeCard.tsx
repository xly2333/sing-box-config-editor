import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { insertJsoncArrayItem, patchJsonc, removeJsoncArrayItem } from '../core/jsonc';

interface Props {
  rawConfig: string;
  parsed: Record<string, any> | null;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

type NewValKind = 'boolean' | 'string' | 'number' | 'object' | 'array' | 'json';

function parseTypedInput(kind: NewValKind, raw: string): { ok: boolean; value?: any; error?: string } {
  if (kind === 'boolean') return { ok: true, value: raw.trim().toLowerCase() !== 'false' && raw.trim() !== '0' };
  if (kind === 'string') return { ok: true, value: raw };
  if (kind === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: '请输入合法数字' };
  }
  if (kind === 'object') return { ok: true, value: {} };
  if (kind === 'array') return { ok: true, value: [] };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (e: any) {
    return { ok: false, error: `JSON 格式错误: ${e?.message || e}` };
  }
}

export const JsonTreeCard: React.FC<Props> = ({ rawConfig, parsed, onUpdateConfig, onNotify }) => {
  const [openPaths, setOpenPaths] = useState<Record<string, boolean>>({});
  const [filterKw, setFilterKw] = useState('');
  const [addingAt, setAddingAt] = useState<string | null>(null);
  const [newKey, setNewKey] = useState('');
  const [newKind, setNewKind] = useState<NewValKind>('boolean');
  const [newValStr, setNewValStr] = useState('true');

  const kw = filterKw.trim().toLowerCase();

  const toggleOpen = (pKey: string) => {
    setOpenPaths((prev) => ({ ...prev, [pKey]: !prev[pKey] }));
  };

  const subtreeMatches = useMemo(() => {
    if (!kw || !parsed) return null;
    const matchSet = new Set<string>();
    const walk = (val: any, pathStr: string): boolean => {
      let hit = pathStr.toLowerCase().includes(kw);
      if (val === null || typeof val !== 'object') {
        if (String(val).toLowerCase().includes(kw)) hit = true;
      } else if (Array.isArray(val)) {
        val.forEach((item, idx) => {
          if (walk(item, `${pathStr}[${idx}]`)) hit = true;
        });
      } else {
        for (const [k, v] of Object.entries(val)) {
          if (walk(v, pathStr ? `${pathStr}.${k}` : k)) hit = true;
        }
      }
      if (hit) matchSet.add(pathStr);
      return hit;
    };
    walk(parsed, '');
    return matchSet;
  }, [parsed, kw]);

  if (!parsed) return null;

  const commitAdd = (parentPath: (string | number)[], isArray: boolean, arrLen: number) => {
    if (!isArray && !newKey.trim()) {
      onNotify('请输入属性键名', false);
      return;
    }
    const parsedVal = parseTypedInput(newKind, newValStr);
    if (!parsedVal.ok) {
      onNotify(parsedVal.error || '值无效', false);
      return;
    }
    if (isArray) {
      onUpdateConfig(insertJsoncArrayItem(rawConfig, parentPath, arrLen, parsedVal.value));
      onNotify(`已向 ${parentPath.join('.') || 'root'} 追加数组项`);
    } else {
      onUpdateConfig(patchJsonc(rawConfig, [...parentPath, newKey.trim()], parsedVal.value));
      onNotify(`已写入字段 ${[...parentPath, newKey.trim()].join('.')}`);
    }
    setAddingAt(null);
    setNewKey('');
    setNewValStr(newKind === 'boolean' ? 'true' : '');
  };

  const renderNode = (val: any, path: (string | number)[], pathKey: string, depth: number): React.ReactNode => {
    if (subtreeMatches && pathKey && !subtreeMatches.has(pathKey)) return null;

    const label = path.length === 0 ? '$ (顶层配置根对象)' : String(path[path.length - 1]);
    const parentIsArray = path.length > 0 && typeof path[path.length - 1] === 'number';
    const isObj = val !== null && typeof val === 'object' && !Array.isArray(val);
    const isArr = Array.isArray(val);

    const handleDeleteSelf = () => {
      if (path.length === 0) return;
      if (parentIsArray) {
        onUpdateConfig(removeJsoncArrayItem(rawConfig, path.slice(0, -1), Number(path[path.length - 1])));
      } else {
        onUpdateConfig(patchJsonc(rawConfig, path, undefined));
      }
      onNotify(`已移除 ${pathKey}`);
    };

    if (!isObj && !isArr) {
      return (
        <div key={pathKey} className="rule-row" style={{ padding: '6px 10px' }}>
          <span className="mono" style={{ fontWeight: 600 }}>
            {parentIsArray ? `[${label}]` : label}
          </span>
          <div className="row" style={{ flex: 1, justifyContent: 'flex-end' }}>
            {typeof val === 'boolean' ? (
              <label className="toggle">
                <input type="checkbox" checked={val} onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, path, e.target.checked))} />
                <span className="toggle-slider" />
              </label>
            ) : typeof val === 'number' ? (
              <input
                type="number"
                className="input mono"
                style={{ width: 150, padding: '4px 8px' }}
                value={val}
                onChange={(e) => {
                  const s = e.target.value;
                  if (s === '') return;
                  const n = Number(s);
                  if (Number.isFinite(n)) onUpdateConfig(patchJsonc(rawConfig, path, n));
                }}
              />
            ) : (
              <input
                className="input mono"
                style={{ maxWidth: 340, padding: '4px 8px' }}
                value={val === null ? '' : String(val)}
                onChange={(e) => onUpdateConfig(patchJsonc(rawConfig, path, e.target.value))}
              />
            )}
            <button className="btn btn-xs" title="删除此字段" onClick={handleDeleteSelf}>删除</button>
          </div>
        </div>
      );
    }

    const entriesCount = isArr ? val.length : Object.keys(val).length;
    const tagHint = isObj && typeof val.tag === 'string' ? ` (${val.tag})` : isObj && typeof val.type === 'string' ? ` (${val.type})` : '';
    const isOpen = depth === 0 || Boolean(kw) || Boolean(openPaths[pathKey]);

    return (
      <div key={pathKey || 'root'} className="sub-card" style={{ padding: depth === 0 ? 0 : '8px 10px', border: depth === 0 ? 'none' : undefined, background: depth === 0 ? 'transparent' : undefined }}>
        <div className="row-between">
          <button
            type="button"
            className={`btn btn-xs ${path.length === 0 ? '' : 'mono'}`}
            style={{ fontWeight: 500 }}
            onClick={() => toggleOpen(pathKey)}
          >
            {isOpen ? <ChevronDown className="ico-sm" strokeWidth={1.75} /> : <ChevronRight className="ico-sm" strokeWidth={1.75} />}{path.length === 0 ? <><span className="mono">$</span> (顶层配置根对象)</> : `${parentIsArray ? `[${label}]` : label}${tagHint}`}{' '}
            <span className="muted mono">{isArr ? `[${entriesCount}]` : `{${entriesCount}}`}</span>
          </button>
          <div className="row">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setOpenPaths((p) => ({ ...p, [pathKey]: true }));
                setAddingAt(addingAt === pathKey ? null : pathKey);
              }}
            >
              <Plus className="ico-sm" strokeWidth={1.75} />{isArr ? '追加项' : '新增键'}
            </button>
            {path.length > 0 && (
              <button type="button" className="btn btn-xs btn-rose" onClick={handleDeleteSelf}>删除</button>
            )}
          </div>
        </div>

        {addingAt === pathKey && (
          <div className="stat-box" style={{ marginTop: 6 }}>
            <div className="row">
              {!isArr && (
                <input
                  className="input mono"
                  style={{ width: 165, padding: '4px 8px' }}
                  placeholder="键名 (如 flush_interval)"
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                />
              )}
              <select
                className="select mono"
                style={{ width: 125, padding: '4px 8px' }}
                value={newKind}
                onChange={(e) => {
                  const k = e.target.value as NewValKind;
                  setNewKind(k);
                  if (k === 'boolean') setNewValStr('true');
                  else if (k === 'number') setNewValStr('0');
                  else setNewValStr('');
                }}
              >
                <option value="boolean">开关 (boolean)</option>
                <option value="string">文本 (string)</option>
                <option value="number">数值 (number)</option>
                <option value="object">空对象 {'{}'}</option>
                <option value="array">空数组 {'[]'}</option>
                <option value="json">自定义 JSON</option>
              </select>
              {newKind === 'boolean' ? (
                <select className="select mono" style={{ width: 96, padding: '4px 8px' }} value={newValStr} onChange={(e) => setNewValStr(e.target.value)}>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : newKind !== 'object' && newKind !== 'array' ? (
                <input
                  className="input mono"
                  style={{ flex: 1, minWidth: 140, padding: '4px 8px' }}
                  placeholder={newKind === 'json' ? '如 {"enabled":true}' : '输入值'}
                  value={newValStr}
                  onChange={(e) => setNewValStr(e.target.value)}
                />
              ) : null}
              <button className="btn btn-xs" onClick={() => commitAdd(path, isArr, isArr ? val.length : 0)}>写入</button>
              <button className="btn btn-xs" onClick={() => setAddingAt(null)}>取消</button>
            </div>
          </div>
        )}

        {isOpen && depth < 7 && (() => {
          if (isArr) {
            const indexed = val.map((child: any, idx: number) => ({ child, idx, key: `${pathKey}[${idx}]` }));
            const filtered = subtreeMatches ? indexed.filter((it: { key: string }) => subtreeMatches.has(it.key)) : indexed;
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, paddingLeft: depth === 0 ? 0 : 10 }}>
                {filtered.slice(0, 60).map((it: { child: any; idx: number; key: string }) =>
                  renderNode(it.child, [...path, it.idx], it.key, depth + 1)
                )}
                {filtered.length > 60 && (
                  <div className="muted">匹配结果共 {filtered.length} 项，已展示前 60 项，可用上方关键词继续缩小范围。</div>
                )}
              </div>
            );
          }
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, paddingLeft: depth === 0 ? 0 : 10 }}>
              {Object.entries(val).map(([k, v]) => renderNode(v, [...path, k], pathKey ? `${pathKey}.${k}` : k, depth + 1))}
            </div>
          );
        })()}
      </div>
    );
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">JSONC 全字段树</h2>
        <input
          className="input mono"
          style={{ width: 'min(320px, 100%)', padding: '5px 10px' }}
          placeholder="搜索键名或值（如 ech / multiplex / certificate）…"
          value={filterKw}
          onChange={(e) => setFilterKw(e.target.value)}
        />
      </div>
      {renderNode(parsed, [], '', 0)}
    </div>
  );
};
