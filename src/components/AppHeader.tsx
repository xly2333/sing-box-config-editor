import React, { useRef } from 'react';
import type { EnvInfo } from '../core/types';

interface Props {
  env: EnvInfo | null;
  lang: 'zh' | 'en';
  theme: 'dark' | 'light';
  activeConfigFile: string;
  configFiles: string[];
  loading: boolean;
  saving: boolean;
  checking: boolean;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onSwitchConfigFile: (nextFile: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSaveAs: () => void;
  onImportFile: (file: File) => void;
  onToggleLang: () => void;
  onToggleTheme: () => void;
  onRunCheck: () => void;
  onSave: () => void;
}

export const AppHeader: React.FC<Props> = ({
  env,
  lang,
  theme,
  activeConfigFile,
  configFiles,
  loading,
  saving,
  checking,
  isDirty,
  canUndo,
  canRedo,
  onSwitchConfigFile,
  onUndo,
  onRedo,
  onSaveAs,
  onImportFile,
  onToggleLang,
  onToggleTheme,
  onRunCheck,
  onSave
}) => {
  const topImportRef = useRef<HTMLInputElement | null>(null);

  const envLabel = env?.adapter === 'ksu'
    ? 'KernelSU · box4magisk'
    : env?.adapter === 'http'
      ? (env.platform === 'android' || env.box4
        ? (lang === 'en' ? 'Android · box4' : 'Android · box4')
        : env.platform === 'windows'
          ? (lang === 'en' ? 'Windows · Local' : 'Windows · 本地')
          : (lang === 'en' ? `Local (${env.platform})` : `本地 (${env.platform})`))
      : (lang === 'en' ? 'Browser Offline' : '浏览器离线');

  const envBadgeCls = env?.adapter === 'ksu' ? 'badge-purple' : env?.adapter === 'http' ? 'badge-sky' : 'badge-amber';

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <span className="topbar-logo">SB</span>
        <span className="topbar-title">{lang === 'en' ? 'sing-box Config Editor' : 'sing-box 配置修改器'}</span>
        <span className="badge badge-muted mono">{__APP_VERSION__}</span>
        <span className={`badge ${envBadgeCls}`}>{envLabel}</span>
      </div>
      <div className="topbar-actions">
        <select
          className="select mono topbar-select"
          title={lang === 'en' ? 'Switch active config file' : '切换当前工作目录下的配置文件'}
          aria-label={lang === 'en' ? 'Active config file' : '当前配置文件'}
          value={activeConfigFile}
          disabled={loading}
          onChange={(e) => onSwitchConfigFile(e.target.value)}
        >
          {configFiles.map((cf) => (
            <option key={cf} value={cf}>{cf}</option>
          ))}
        </select>
        <button className="btn btn-sm" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={onUndo}>
          ↶
        </button>
        <button className="btn btn-sm" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!canRedo} onClick={onRedo}>
          ↷
        </button>
        <button className="btn btn-sm" title={lang === 'en' ? 'Save As' : '另存为新文件'} disabled={loading || saving} onClick={onSaveAs}>
          {lang === 'en' ? 'Save As' : '另存'}
        </button>
        <button
          className="btn btn-sm"
          title={lang === 'en' ? 'Import JSONC / Clash / Xray / SIP008 / Base64 / URI / box.zip' : '导入 JSONC / Clash / Xray / SIP008 / Base64 / 分享链接 / box.zip'}
          disabled={loading}
          onClick={() => topImportRef.current?.click()}
        >
          {lang === 'en' ? 'Import' : '导入'}
        </button>
        <input
          ref={topImportRef}
          type="file"
          accept=".json,.jsonc,.yaml,.yml,.txt,.conf,.zip"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportFile(f);
            e.target.value = '';
          }}
        />
        <button
          className="btn btn-sm mono"
          title="切换中英导航 / Switch Language"
          onClick={onToggleLang}
        >
          {lang === 'zh' ? 'EN' : '中'}
        </button>
        <button
          className="btn btn-sm"
          title={lang === 'en' ? 'Toggle light/dark theme' : '切换深浅主题'}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? (lang === 'en' ? 'Light' : '浅色') : (lang === 'en' ? 'Dark' : '深色')}
        </button>
        {isDirty && <span className="badge badge-amber">{lang === 'en' ? 'Unsaved' : '未保存'}</span>}
        <button className="btn btn-sm" disabled={checking || loading} onClick={onRunCheck}>
          {checking ? (lang === 'en' ? 'Checking…' : '预检…') : (lang === 'en' ? 'Check' : '预检')}
        </button>
        <button className="btn btn-sm btn-primary" disabled={saving || loading || !isDirty} onClick={onSave}>
          {saving ? (lang === 'en' ? 'Saving…' : '保存…') : (lang === 'en' ? 'Save' : '保存')}
        </button>
      </div>
    </header>
  );
};
