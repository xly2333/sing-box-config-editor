import React, { useEffect, useState } from 'react';
import { switchPlatformInbounds, syncBox4Inbound } from '../core/presets';
import type { Box4ConfigInfo } from '../core/types';
import { fieldText, isPort } from './featuresInputs';

interface Props {
  rawConfig: string;
  activeBox4: Box4ConfigInfo | null;
  port?: unknown;
  onUpdateConfig: (nextRaw: string) => void;
  onNotify: (message: string, ok?: boolean) => void;
}

export function InboundPresets({ rawConfig, activeBox4, port, onUpdateConfig, onNotify }: Props) {
  const initial = fieldText(activeBox4?.tproxyPort ?? port ?? 1536);
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  const valid = isPort(draft);
  const redirect = activeBox4?.redirPort ?? (Number(draft) === 1536 ? 9797 : Number(draft));
  const redirectValid = isPort(String(redirect));
  const method = fieldText(activeBox4?.proxyMethod).toUpperCase();
  const syncPort = method === 'REDIRECT' ? activeBox4?.redirPort : method === 'CORE' ? null : activeBox4?.tproxyPort;
  const canSync = !!method && (syncPort == null || isPort(String(syncPort)));

  function apply(target: Parameters<typeof switchPlatformInbounds>[1], label: string, p?: number) {
    if (p !== undefined && (!valid || !isPort(String(p)))) return;
    onUpdateConfig(switchPlatformInbounds(rawConfig, target, p));
    onNotify('已切换为 ' + label + (p ? ' (:' + p + ')' : ''));
  }
  return (
    <>
      <div className="muted">快捷预设会保留已有 mixed / socks / http / direct 辅助端口</div>
      <div className="row">
        {activeBox4 && (
          <button className="btn btn-sm" disabled={!canSync}
            onClick={() => { onUpdateConfig(syncBox4Inbound(rawConfig, activeBox4)); onNotify('已按 box4 配置自动对齐入站与端口'); }}>
            按 box4 对齐 ({method || '未识别'})
          </button>
        )}
        <button className="btn btn-sm" onClick={() => apply('android-ebpf', 'Android eBPF 入站')}>切为 Android eBPF</button>
        <div className="row">
          <input aria-label="快捷端口" inputMode="numeric" className="input mono" style={{ width: 82 }}
            value={draft} aria-invalid={!valid} onChange={e => setDraft(e.target.value)} />
          <button className="btn btn-sm" disabled={!valid} onClick={() => apply('box4-tproxy', 'TPROXY', Number(draft))}>切为 TPROXY</button>
          <button className="btn btn-sm" disabled={!valid || !redirectValid} onClick={() => apply('box4-redirect', 'REDIRECT', redirect)}>切为 REDIRECT</button>
        </div>
        <button className="btn btn-sm" onClick={() => apply('windows-tun', 'Windows TUN + Mixed 入站')}>切为 Windows TUN</button>
        <button className="btn btn-sm" onClick={() => apply('mixed-only', '仅 Mixed 本地入站')}>仅 Mixed 本地</button>
      </div>
      {!valid && <span className="field-error" role="alert">快捷端口须为 1–65535 的整数</span>}
      {activeBox4 && (!canSync || (valid && !redirectValid)) &&
        <span className="field-error" role="alert">请检查 box4 模式及端口（1–65535）</span>}
    </>
  );
}
