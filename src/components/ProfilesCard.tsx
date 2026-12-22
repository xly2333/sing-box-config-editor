import React, { useEffect, useState } from 'react';
import { Bookmark, Check, Pencil, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { PlatformBridge, ProfileEntry } from '../core/types';
import { useDialog } from './DialogProvider';

interface Props {
  bridge: PlatformBridge;
  workDir?: string;
  activeConfigFile?: string;
  rawConfig: string;
  onProfileActivated: (content: string, name: string) => void;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const ProfilesCard: React.FC<Props> = ({ bridge, workDir, activeConfigFile = 'config.json', rawConfig, onProfileActivated, onNotify }) => {
  const { confirm, prompt } = useDialog();
  const [profiles, setProfiles] = useState<ProfileEntry[]>([]);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!bridge.listProfiles) return;
    try { setProfiles(await bridge.listProfiles()); } catch { /* ignore */ }
  };
  useEffect(() => { void load(); }, [bridge, workDir]);
  if (!bridge.listProfiles) return null;

  const save = async () => {
    const nm = newName.trim();
    if (!nm || !bridge.saveProfile) return;
    setBusy(true);
    try {
      const r = await bridge.saveProfile(nm, rawConfig);
      if (r.ok) { setNewName(''); onNotify(`已保存配置方案「${r.name}」`); await load(); }
    } catch (e: any) { onNotify(`保存失败: ${e?.message || e}`, false); }
    finally { setBusy(false); }
  };

  const activate = async (name: string) => {
    if (!bridge.activateProfile) return;
    const ok = await confirm({
      title: '切换配置方案',
      message: `将方案「${name}」写入当前 ${activeConfigFile}？\n切换前会自动执行 sing-box check 预检并备份当前配置。`,
      confirmLabel: '切换生效'
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await bridge.activateProfile(name, activeConfigFile);
      if (!r.ok || r.content === undefined) { onNotify(r.error || '内核预检未通过', false); return; }
      onProfileActivated(r.content, name);
      onNotify(`已将方案「${name}」应用到 ${activeConfigFile}，点击「重启应用配置」即可生效`);
    } catch (e: any) { onNotify(`切换失败: ${e?.message || e}`, false); }
    finally { setBusy(false); }
  };

  const rename = async (from: string) => {
    if (!bridge.renameProfile) return;
    const to = await prompt({
      title: `重命名方案「${from}」`,
      defaultValue: from
    });
    if (!to || to.trim() === from) return;
    try { await bridge.renameProfile(from, to.trim()); onNotify(`已重命名为「${to.trim()}」`); await load(); }
    catch (e: any) { onNotify(`重命名失败: ${e?.message || e}`, false); }
  };

  const remove = async (name: string) => {
    if (!bridge.deleteProfile) return;
    const ok = await confirm({
      title: '删除配置方案',
      message: `确定永久删除配置方案「${name}」？`,
      danger: true,
      confirmLabel: '确认删除'
    });
    if (!ok) return;
    try { await bridge.deleteProfile(name); onNotify(`已删除方案「${name}」`); await load(); }
    catch (e: any) { onNotify(`删除失败: ${e?.message || e}`, false); }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Bookmark className="ico" strokeWidth={1.75} />
          配置方案
          <span className="badge badge-muted">{profiles.length} 个</span>
        </h2>
        <button className="btn btn-sm" onClick={() => void load()}>
          <RefreshCw className="ico-sm" strokeWidth={1.75} />
          刷新
        </button>
      </div>
      <div className="row">
        <input className="input flex-1" placeholder="方案名（如：日常 / 备用机场 / 游戏直连）" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
        <button className="btn btn-primary btn-sm" disabled={busy || !newName.trim()} onClick={() => void save()}>
          <Save className="ico-sm" strokeWidth={1.75} />
          另存当前为方案
        </button>
      </div>
      {profiles.length === 0 ? <div className="muted">可将当前配置保存为方案，随时一键切换（切换前强制 sing-box check）。</div> : (
        <div className="grid-2">
          {profiles.map((p) => (
            <div key={p.name} className="sub-card">
              <div className="row-between"><strong>{p.name}</strong><span className="muted mono">{(p.bytes / 1024).toFixed(1)} KB</span></div>
              <div className="row">
                <button className="btn btn-emerald btn-xs" disabled={busy} onClick={() => void activate(p.name)}>
                  <Check className="ico-sm" strokeWidth={1.75} />
                  切换生效
                </button>
                <button className="btn btn-xs" disabled={busy} onClick={() => void rename(p.name)}>
                  <Pencil className="ico-sm" strokeWidth={1.75} />
                  重命名
                </button>
                <button className="btn btn-xs btn-rose" disabled={busy} onClick={() => void remove(p.name)}>
                  <Trash2 className="ico-sm" strokeWidth={1.75} />
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
