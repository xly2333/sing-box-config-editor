import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Check, Pencil, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { PlatformBridge, ProfileEntry } from '../core/types';
import { cleanProfileName } from '../adapters/ksuShell';
import { configObject } from '../adapters/workspaceConfig';
import { useDialog } from './DialogProvider';

interface Props {
  bridge: PlatformBridge;
  workDir?: string;
  activeConfigFile?: string;
  rawConfig: string;
  onActivateProfile: (name: string) => Promise<void>;
  saving: boolean;
  isDirty: boolean;
  onNotify: (msg: string, ok?: boolean) => void;
}

export const ProfilesCard: React.FC<Props> = ({ bridge, workDir, activeConfigFile = 'config.json', rawConfig, saving, isDirty, onActivateProfile, onNotify }) => {
  const { confirm, prompt } = useDialog();
  const [profiles, setProfiles] = useState<ProfileEntry[]>([]);
  const [newName, setNewName] = useState('');
  const [working, setWorking] = useState(false);
  const busy = working || saving;
  const listId = useRef(0);
  const lock = useRef(false);

  const load = async () => {
    if (!bridge.listProfiles) return;
    const id = ++listId.current;
    try {
      const list = await bridge.listProfiles();
      if (id === listId.current) setProfiles(list);
    } catch {
      if (id === listId.current) onNotify('无法读取方案列表', false);
    }
  };
  useEffect(() => {
    void load();
    return () => { listId.current++; };
  }, [bridge, workDir]);
  if (!bridge.listProfiles) return null;

  async function run(task: () => Promise<void>) {
    if (busy || lock.current) return;
    lock.current = true;
    setWorking(true);
    try { await task(); }
    catch (e: any) { onNotify('方案操作失败：' + e.message, false); }
    finally { lock.current = false; setWorking(false); }
  }

  async function available(input: string) {
    const id = cleanProfileName(input);
    if (!id) throw new Error('请输入有效的方案名');
    const list = await bridge.listProfiles!();
    // Node can resolve a listed ID ending in .json literally. Go normalizes
    // a new name first, so neither candidate may collide with an existing ID.
    const candidates = [id.toLowerCase(), input.trim().toLowerCase()];
    const existing = list.find(p => candidates.includes(p.name.toLowerCase()));
    if (existing) {
      onNotify('方案「' + existing.name + '」已存在，请使用其他名称', false);
      return false;
    }
    return true;
  }

  const save = () => run(async () => {
    const name = newName.trim();
    if (!name || !bridge.saveProfile) return;
    configObject(rawConfig);
    if (!await available(name)) return;
    const result = await bridge.saveProfile(name, rawConfig, { createOnly: true });
    if (!result.ok) throw new Error('无法保存方案');
    setNewName('');
    onNotify('已保存配置方案「' + result.name + '」');
    await load();
  });

  const activate = async (name: string) => {
    if (busy || lock.current) return;
    const ok = await confirm({
      title: '切换配置方案', danger: true, confirmLabel: '切换生效',
      message: (isDirty ? '当前未保存草稿将被丢弃。\n' : '') +
        '将方案「' + name + '」写入 ' + activeConfigFile + '？切换前会尝试执行 sing-box check 并备份当前配置。'
    });
    if (ok) await run(() => onActivateProfile(name));
  };

  const rename = async (from: string) => {
    const renameProfile = bridge.renameProfile;
    if (busy || lock.current || !renameProfile) return;
    const to = (await prompt({ title: '重命名方案「' + from + '」', defaultValue: from }))?.trim();
    if (!to || to === from) return;
    await run(async () => {
      if (!await available(to)) return;
      const result = await renameProfile.call(bridge, from, to);
      if (!result.ok) throw new Error('无法重命名方案');
      onNotify('已重命名为「' + result.name + '」');
      await load();
    });
  };

  const remove = async (name: string) => {
    if (busy || lock.current || !bridge.deleteProfile || !await confirm({
      title: '删除配置方案', message: '确定永久删除配置方案「' + name + '」？',
      danger: true, confirmLabel: '确认删除'
    })) return;
    await run(async () => {
      if (!(await bridge.deleteProfile!(name)).ok) throw new Error('无法删除方案');
      onNotify('已删除方案「' + name + '」');
      await load();
    });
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
        <input aria-label="方案名" className="input flex-1" disabled={busy} placeholder="方案名（如：日常 / 备用机场 / 游戏直连）" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
        <button className="btn btn-sm" disabled={busy || !newName.trim()} onClick={() => void save()}>
          <Save className="ico-sm" strokeWidth={1.75} />
          另存当前为方案
        </button>
      </div>
      {profiles.length === 0 ? <div className="muted">可将当前配置保存为方案，随时一键切换（切换前会尝试执行 sing-box check）。</div> : (
        <div className="grid-2">
          {profiles.map((p) => (
            <div key={p.name} className="sub-card">
              <div className="row-between"><strong>{p.name}</strong><span className="muted mono">{(p.bytes / 1024).toFixed(1)} KB</span></div>
              <div className="row">
                <button className="btn btn-xs" disabled={busy} onClick={() => void activate(p.name)}>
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
