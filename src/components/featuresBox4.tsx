import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Box4ConfigInfo, Box4ExtraInfo, PlatformBridge } from '../core/types';

const flags = {
  PROXY_IPV6: 'TPROXY 模式下接管 IPv6',
  BLOCK_QUIC: '拦截 UDP 443 QUIC',
  APP_PROXY_ENABLE: '启用分应用黑白名单',
  PERFORMANCE_MODE: '高性能转发'
};
const lists = { BYPASS_APPS_LIST: '绕过应用', PROXY_APPS_LIST: '仅代理应用' };
type Key = keyof typeof flags | keyof typeof lists | 'PROXY_MODE' | 'APP_PROXY_MODE';
type Settings = Partial<Record<Key, string | number | boolean>>;
type Extra = Box4ExtraInfo & { sources?: Record<string, string> };
interface State {
  extra?: Extra;
  base: Settings;
  edits: Settings;
  pending?: Settings;
}

const basename = (path: unknown) => typeof path === 'string' ? path.split(/[/\\]/).pop() : '';
const flag = (value: unknown) => typeof value === 'boolean' ? value : undefined;

function readSettings(ex: Extra): Settings {
  return {
    PROXY_MODE: [0, 1, 2, 3].includes(ex.proxyMode ?? -1) ? ex.proxyMode : undefined,
    PROXY_IPV6: ex.proxyIpv6 === 0 || ex.proxyIpv6 === 1 ? ex.proxyIpv6 : undefined,
    BLOCK_QUIC: flag(ex.blockQuic),
    PERFORMANCE_MODE: flag(ex.perfMode),
    APP_PROXY_ENABLE: flag(ex.appProxyEnable),
    APP_PROXY_MODE: ['blacklist', 'whitelist'].includes(ex.appProxyMode ?? '') ? ex.appProxyMode : undefined,
    BYPASS_APPS_LIST: typeof ex.bypassAppsList === 'string' ? ex.bypassAppsList : undefined,
    PROXY_APPS_LIST: typeof ex.proxyAppsList === 'string' ? ex.proxyAppsList : undefined
  };
}

function normalized(key: Key, value: Settings[Key]) {
  return key in lists && typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;
}

function difference(base: Settings, edits: Settings, submitting = false) {
  const patch: Settings = {};
  for (const key of Object.keys(edits) as Key[]) {
    // Keep the literal textarea draft across reads. Only the wire format is single-line.
    const value = submitting ? normalized(key, edits[key]) : edits[key];
    const original = submitting ? normalized(key, base[key]) : base[key];
    if (value !== undefined && value !== original) patch[key] = value;
  }
  return patch;
}

interface Props {
  bridge?: PlatformBridge;
  visible: boolean;
  box4?: Box4ConfigInfo | null;
  workDir?: string;
  onRefreshEnv: () => Promise<void>;
  onNotify: (message: string, ok?: boolean) => void;
}

export function FeaturesBox4({ bridge, visible, box4, workDir, onRefreshEnv, onNotify }: Props) {
  const [state, setState] = useState<State>({ base: {}, edits: {} });
  const [loadError, setLoadError] = useState(false);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const { extra, base, edits, pending } = state;
  const form = { ...base, ...edits };
  const patch = difference(base, edits, true);

  const reload = useCallback(async () => {
    if (!bridge?.getBox4Extra) return;
    const id = ++sequence.current;
    try {
      const ex = await bridge.getBox4Extra();
      if (id !== sequence.current) return;
      const fresh = readSettings(ex);
      setLoadError(false);
      setState(prev => ({ extra: ex, base: fresh, edits: difference(fresh, prev.edits) }));
    } catch {
      if (id === sequence.current) setLoadError(true);
    }
  }, [bridge]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current++; };
  }, []);
  useEffect(() => { if (!pending) void reload(); }, [reload, box4, pending]);

  function edit(key: Key, value: Settings[Key]) {
    setState(prev => {
      const next = { ...prev.edits, [key]: value };
      // Reverting to the original value during a write is a new edit.
      if (!Object.hasOwn(prev.pending ?? {}, key) && value === prev.base[key]) delete next[key];
      return { ...prev, edits: next };
    });
  }

  async function save() {
    if (!bridge?.updateBox4Settings || pending || !Object.keys(patch).length) return;
    sequence.current++;
    setState(prev => ({ ...prev, pending: patch }));
    let saved = false;
    try {
      const body = bridge.kind === 'http' && workDir ? { ...patch, expectedWorkDir: workDir } : patch;
      const result = await bridge.updateBox4Settings(body);
      if (!mounted.current) return;
      if (!result.ok) {
        onNotify(result.error || '更新 tproxy.conf 失败', false);
        return;
      }
      saved = true;
      onNotify(result.message || '已更新 tproxy.conf 设置');
      await onRefreshEnv();
    } catch {
      if (mounted.current) onNotify(saved ? '设置已保存，刷新环境失败' : '保存失败，修改已保留', false);
    } finally {
      if (mounted.current) {
        const accepted = saved;
        setState(prev => {
          const next = accepted ? { ...prev.base, ...patch } : prev.base;
          const remaining = { ...prev.edits };
          if (accepted) {
            for (const key of Object.keys(patch) as Key[]) {
              if (remaining[key] === edits[key]) delete remaining[key];
            }
          }
          return { extra: prev.extra, base: next, edits: difference(next, remaining) };
        });
      }
    }
  }

  if (!visible) return null;
  if (!extra?.available) return loadError ? <div className="muted">无法读取 tproxy.conf 设置</div> : null;
  function source(key: Key) {
    const origins = extra?.sources;
    const alias = key === 'PROXY_IPV6' ? 'ipv6' : key === 'APP_PROXY_MODE' ? 'proxy_mode' : key;
    const file = basename(origins?.[key] ?? origins?.[alias]);
    return file && <span className="muted">来源 {file}</span>;
  }

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">Android box4 劫持模式与分应用控制
          <span className="badge badge-muted mono">{basename(extra.tproxyConf) || 'tproxy.conf'}</span>
        </h2>
        <button className="btn btn-primary btn-sm" disabled={!!pending || !bridge?.updateBox4Settings || !Object.keys(patch).length} onClick={save}>
          {pending ? '保存中…' : '保存 tproxy.conf 设置'}
        </button>
      </div>
      <div className="muted">{loadError ? '刷新失败，显示上次读取的设置。' : ''}
        使用 ebpf-in 或 tun-in 时，建议选择 3（Core 核心接管），避免重复挂载 iptables 规则。只保存改动过的字段。
      </div>
      <div className="grid-2">
        <label className="field">劫持模式 (PROXY_MODE)
          <select className="select" value={String(form.PROXY_MODE ?? '')} onChange={e => edit('PROXY_MODE', Number(e.target.value))}>
            <option disabled value="">未识别</option>
            <option value="0">0 — 自动 TPROXY</option>
            <option value="1">1 — 强制 TPROXY</option>
            <option value="2">2 — REDIRECT（仅 TCP）</option>
            <option value="3">3 — Core 核心接管</option>
          </select>
          {source('PROXY_MODE')}
        </label>
        <label className="field">分应用代理模式 (APP_PROXY_MODE)
          <select className="select" value={String(form.APP_PROXY_MODE ?? '')} onChange={e => edit('APP_PROXY_MODE', e.target.value)}>
            <option disabled value="">未识别</option>
            <option value="blacklist">blacklist（黑名单绕过）</option>
            <option value="whitelist">whitelist（仅代理白名单应用）</option>
          </select>
          {source('APP_PROXY_MODE')}
        </label>
      </div>
      <div className="grid-2">
        {(Object.keys(flags) as (keyof typeof flags)[]).map(key => (
          <div className="switch-row" key={key}>
            <div><strong>{key}</strong><div className="muted">{flags[key]}</div>{source(key)}</div>
            {base[key] === undefined ? (
              <select aria-label={key} className="select box4-flag" value={form[key] === undefined ? '' : Number(form[key])}
                onChange={e => edit(key, e.target.value === '' ? undefined : key === 'PROXY_IPV6' ? Number(e.target.value) : e.target.value === '1')}>
                <option value="">未识别</option>
                <option value="1">开启</option>
                <option value="0">关闭</option>
              </select>
            ) : (
              <label className="toggle">
                <input type="checkbox" aria-label={key} checked={Boolean(form[key])}
                  onChange={e => edit(key, key === 'PROXY_IPV6' ? Number(e.target.checked) : e.target.checked)} />
                <span className="toggle-slider" />
              </label>
            )}
          </div>
        ))}
      </div>
      {(form.APP_PROXY_ENABLE || edits.BYPASS_APPS_LIST !== undefined || edits.PROXY_APPS_LIST !== undefined) && (
        <div className="grid-2">
          {(Object.keys(lists) as (keyof typeof lists)[]).map(key => (
            <label key={key} className="field">{lists[key]} ({key})
              <textarea className="textarea mono" aria-label={key} placeholder="包名用空格或换行分隔"
                value={String(form[key] ?? '')} onChange={e => edit(key, e.target.value)} />
              {source(key)}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
