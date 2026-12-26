import React, { useRef } from 'react';
import { Box, FilePlus2, Moon, Redo2, Save, ShieldCheck, Sun, Undo2, Upload } from 'lucide-react';
import type { EnvInfo } from '../core/types';

export type AccentId = 'default' | 'blue' | 'sage' | 'amber';

const ACCENT_LABEL: Record<AccentId, string> = {
  default: '单色 / Mono',
  blue: '海蓝 / Blue',
  sage: '鼠尾草 / Sage',
  amber: '琥珀 / Amber'
};

interface Props {
  env: EnvInfo | null;
  lang: 'zh' | 'en';
  theme: 'dark' | 'light';
  accent: AccentId;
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
  onCycleAccent: () => void;
  onRunCheck: () => void;
  onSave: () => void;
}

export const AppHeader: React.FC<Props> = ({
  env, lang, theme, accent, activeConfigFile, configFiles,
  loading, saving, checking, isDirty, canUndo, canRedo,
  onSwitchConfigFile, onUndo, onRedo, onSaveAs, onImportFile,
  onToggleLang, onToggleTheme, onCycleAccent, onRunCheck, onSave
}) => {
  const topImportRef = useRef<HTMLInputElement | null>(null);

  const envLabel = env?.adapter === 'ksu'
    ? 'KernelSU · box4magisk'
    : env?.adapter === 'http'
      ? (env.platform === 'android' || env.box4
        ? 'Android · box4'
        : env.platform === 'windows'
          ? (lang === 'en' ? 'Windows · Local' : 'Windows · 本地')
          : (lang === 'en' ? `Local (${env.platform})` : `本地 (${env.platform})`))
      : (lang === 'en' ? 'Browser Offline' : '浏览器离线');

  const envBadgeCls = env?.adapter === 'ksu' ? 'badge-purple' : env?.adapter === 'http' ? 'badge-sky' : 'badge-amber';

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <span className="topbar-logo" aria-hidden="true">
          <Box className="ico" strokeWidth={1.9} />
        </span>
        <span className="topbar-title">{lang === 'en' ? 'sing-box Config Editor' : 'sing-box 配置修改器'}</span>
        <span className="badge badge-muted mono topbar-version">{__APP_VERSION__}</span>
        <span className={`badge ${envBadgeCls}`}>{envLabel}</span>
      </div>
      <div className="topbar-actions">
        <select
          className="select mono topbar-select"
          title={lang === 'en' ? 'Switch active config file' : '切换当前工作目录下的配置文件'}
          aria-label={lang === 'en' ? 'Active config file' : '当前配置文件'}
          value={activeConfigFile}
          disabled={loading || saving}
          onChange={(e) => onSwitchConfigFile(e.target.value)}
        >
          {configFiles.map((cf) => (
            <option key={cf} value={cf}>{cf}</option>
          ))}
        </select>
        <button className="btn btn-sm" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={loading || !canUndo} onClick={onUndo}>
          <Undo2 className="ico-sm" strokeWidth={1.75} />
        </button>
        <button className="btn btn-sm" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={loading || !canRedo} onClick={onRedo}>
          <Redo2 className="ico-sm" strokeWidth={1.75} />
        </button>
        <button className="btn btn-sm" title={lang === 'en' ? 'Save As' : '另存为新文件'} disabled={loading || saving} onClick={onSaveAs}>
          <FilePlus2 className="ico-sm" strokeWidth={1.75} />
          {lang === 'en' ? 'Save As' : '另存'}
        </button>
        <button
          className="btn btn-sm"
          title={lang === 'en' ? 'Import JSONC / Clash / Xray / SIP008 / Base64 / URI / box.zip' : '导入 JSONC / Clash / Xray / SIP008 / Base64 / 分享链接 / box.zip'}
          disabled={loading || saving}
          onClick={() => topImportRef.current?.click()}
        >
          <Upload className="ico-sm" strokeWidth={1.75} />
          {lang === 'en' ? 'Import' : '导入'}
        </button>
        <input aria-label="导入配置文件"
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
        <button className="btn btn-sm mono" title="切换中英导航 / Switch Language" onClick={onToggleLang}>
          {lang === 'zh' ? 'EN' : '中'}
        </button>
        <button
          className="btn btn-sm"
          title={`${lang === 'en' ? 'Cycle accent color' : '切换强调色'}: ${ACCENT_LABEL[accent]}`}
          aria-label="Cycle accent color"
          onClick={onCycleAccent}
        >
          <span className="accent-dot" />
        </button>
        <button
          className="btn btn-sm"
          title={lang === 'en' ? 'Toggle light/dark theme' : '切换深浅主题'}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? <Sun className="ico-sm" strokeWidth={1.75} /> : <Moon className="ico-sm" strokeWidth={1.75} />}
        </button>
        {isDirty && <span className="badge badge-amber">{lang === 'en' ? 'Unsaved' : '未保存'}</span>}
        <button className="btn btn-sm" disabled={checking || loading || saving} onClick={onRunCheck}>
          <ShieldCheck className="ico-sm" strokeWidth={1.75} />
          {checking ? (lang === 'en' ? 'Checking…' : '预检…') : (lang === 'en' ? 'Check' : '预检')}
        </button>
        <button className="btn btn-sm btn-primary" disabled={saving || loading || !isDirty} onClick={onSave}>
          <Save className="ico-sm" strokeWidth={1.75} />
          {saving ? (lang === 'en' ? 'Saving…' : '保存…') : (lang === 'en' ? 'Save' : '保存')}
        </button>
      </div>
    </header>
  );
};
