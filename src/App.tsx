import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useWorkspaceController } from './hooks/useWorkspaceController';
import { AppHeader, type AccentId } from './components/AppHeader';
import { AppNav, type TabId } from './components/AppNav';
import { OverviewTab } from './components/OverviewTab';
import { allProviders, providerConflict, relativeFile } from './components/providerPaths';
import { toProviderNodes, workspaceProviderWriter } from './components/providerLocal';

const RulesTab = lazy(() => import('./components/RulesTab').then((m) => ({ default: m.RulesTab })));
const ProvidersTab = lazy(() => import('./components/ProvidersTab').then((m) => ({ default: m.ProvidersTab })));
const FeaturesTab = lazy(() => import('./components/FeaturesTab').then((m) => ({ default: m.FeaturesTab })));
const CodeTab = lazy(() => import('./components/CodeTab').then((m) => ({ default: m.CodeTab })));

const ACCENTS: AccentId[] = ['default', 'blue', 'sage', 'amber'];

class CodeChunkBoundary extends React.Component<{ children: React.ReactNode; fallback: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

const CodeChunkFallback: React.FC<{ file: string; text: string; onUpdate: (text: string) => void; onNotify: (msg: string, ok?: boolean) => void }> =
  ({ file, text, onUpdate, onNotify }) => {
    const copy = async () => {
      try { await navigator.clipboard.writeText(text); onNotify('草稿已复制'); }
      catch { onNotify('复制失败，请在文本框中手动复制', false); }
    };
    const exportText = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
      a.download = file.split(/[/\\]/).pop() || 'config.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    return <div className="card" role="alert">
      <h2 className="card-title">源码编辑器加载失败</h2>
      <p className="muted">仍可在下方编辑、复制或导出当前草稿。</p>
      <textarea aria-label="配置源码草稿" className="textarea mono" rows={18} spellCheck={false} value={text} onChange={e => onUpdate(e.target.value)} />
      <div className="row"><button className="btn" onClick={() => void copy()}>复制草稿</button><button className="btn" onClick={exportText}>导出草稿</button></div>
    </div>;
  };

const safeGetStorage = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const safeSetStorage = (key: string, val: string) => { try { localStorage.setItem(key, val); } catch { /* ignore */ } };

class ViewBoundary extends React.Component<{ children: React.ReactNode; repair: () => void; header?: boolean }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? (
      <div className="card" role="alert">
        {this.props.header ? '顶栏无法显示，草稿已保留。' : '配置字段异常，当前视图无法显示。草稿已保留。'}
        <button className="btn" onClick={this.props.repair}>{this.props.header ? '重新加载工作区' : '前往源码修复'}</button>
      </div>
    ) : this.props.children;
  }
}

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>('overview');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (safeGetStorage('sb_theme') === 'light' ? 'light' : 'dark'));
  const [accent, setAccent] = useState<AccentId>(() => {
    const saved = safeGetStorage('sb_accent') as AccentId | null;
    return saved && ACCENTS.includes(saved) ? saved : 'default';
  });
  const [lang, setLang] = useState<'zh' | 'en'>(() => (safeGetStorage('sb_lang') === 'en' ? 'en' : 'zh'));

  const [draggingFile, setDraggingFile] = useState(false);
  const dragDepthRef = useRef(0);
  const workspace = useWorkspaceController(() => setTab('code'), undefined, lang);
  const {
    bridge, env, activeBox4, activeConfigFile, configFiles, loading, saving, checking, isDirty,
    rawConfig, savedConfig, analysis, undoCount, redoCount, handleUndo, handleRedo, updateConfig,
    toast, notify, localRuleSets, localRuleSetMeta, providerFiles, companionsLoading,
    workspaceEpoch, expectedWorkDir, handleSaveLocalRuleSet, handleProviderFetched,
    handleSaveAsNewConfig, handleSwitchConfigFile, handleUniversalImport, handleRunCheck,
    handleSaveConfig, handleQuickFix, refreshEnvStatus, checkResult, backups, handleRestoreBackup
  } = workspace;
  const errCount = analysis.issues.filter(i => i.severity === 'error').length;
  const providerWriter = workspaceProviderWriter(workspace);
  const saveLocalProvider: typeof providerWriter = async (tag, nodes, relPath, meta) => {
    if (relPath !== undefined) return providerWriter(tag, nodes, relPath, meta);
    // Older callers pass a relative path and raw outbounds. Resolve the same
    // local file and snapshot before routing them through the checked writer.
    if (companionsLoading || meta !== undefined || providerFiles[tag] || !tag.includes('/')) return false;
    const local = allProviders(analysis).filter(p => p?.type === 'local');
    const match = local.find(p => relativeFile(p.path) === tag);
    if (!match || local.some(p => !relativeFile(p.path)) ||
      providerConflict(analysis, configFiles, match.tag, tag, match)) return false;
    return providerWriter(match.tag, toProviderNodes(nodes), tag, providerFiles[match.tag]?.meta);
  };

  useEffect(() => {
    const clear = () => { dragDepthRef.current = 0; setDraggingFile(false); };
    const events = ['dragend', 'drop', 'blur'];
    events.forEach(name => window.addEventListener(name, clear));
    return () => events.forEach(name => window.removeEventListener(name, clear));
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    safeSetStorage('sb_theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f0f0f0' : '#181818');
  }, [theme]);

  useEffect(() => {
    if (accent === 'default') delete document.documentElement.dataset.accent;
    else document.documentElement.dataset.accent = accent;
    safeSetStorage('sb_accent', accent);
  }, [accent]);

  return (
    <div
      className="app-shell"
      onDragEnter={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); dragDepthRef.current++; setDraggingFile(true); } }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDragLeave={(e) => { if (e.dataTransfer.types.includes('Files')) { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (dragDepthRef.current === 0) setDraggingFile(false); } }}
      onDrop={(e) => { e.preventDefault(); dragDepthRef.current = 0; setDraggingFile(false); const f = e.dataTransfer.files?.[0]; if (f) void handleUniversalImport(f); }}
    >
      {draggingFile && (
        <div className="dropzone-overlay">
          <div>{lang === 'en' ? 'Drop file to import config or archive' : '松开鼠标即可导入配置或压缩包'}</div>
          <div className="muted">sing-box JSONC / Clash·Mihomo YAML / Xray / SIP008 / Base64 / URI / box.zip</div>
        </div>
      )}

      <ViewBoundary header key={workspaceEpoch} repair={workspace.retryLoad}>
        <AppHeader
          env={env} lang={lang} theme={theme} accent={accent} activeConfigFile={activeConfigFile} configFiles={configFiles}
          loading={loading || !!workspace.failure} saving={saving} checking={checking} isDirty={isDirty}
          canUndo={!saving && undoCount > 0} canRedo={!saving && redoCount > 0}
          onSwitchConfigFile={(f) => void handleSwitchConfigFile(f)}
          onUndo={handleUndo} onRedo={handleRedo} onSaveAs={() => void handleSaveAsNewConfig()}
          onImportFile={(f) => void handleUniversalImport(f)}
          onToggleLang={() => setLang((l) => { const nx = l === 'zh' ? 'en' : 'zh'; safeSetStorage('sb_lang', nx); return nx; })}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          onCycleAccent={() => setAccent((a) => ACCENTS[(ACCENTS.indexOf(a) + 1) % ACCENTS.length])}
          onRunCheck={() => void handleRunCheck()} onSave={() => void handleSaveConfig()}
        />
      </ViewBoundary>

      {toast && <div className={`toast ${toast.ok ? 'toast-ok' : 'toast-err'}`} role="status" aria-live="polite">{toast.msg}</div>}

      <div className="layout-body">
        <AppNav tab={tab} lang={lang} errCount={errCount} variant="sidebar" onSelect={setTab} />

        <main className="main-content">
          {workspace.failure && !loading && (
            <div role="alert" className="card">
              {workspace.failure}
              <button className="btn" onClick={workspace.retryLoad}>重新加载工作区</button>
            </div>
          )}
          {!bridge && workspace.failure ? null : loading || !bridge ? (
            <div className="card"><div className="muted">{lang === 'en' ? 'Detecting environment and loading sing-box config…' : '正在探测运行环境并读取 sing-box 配置…'}</div></div>
          ) : (
            <ViewBoundary key={tab + workspace.workspaceEpoch} repair={() => setTab('code')}>
              <Suspense fallback={<div className="card"><div className="muted">{lang === 'en' ? 'Loading view…' : '正在加载视图…'}</div></div>}>
                {tab === 'overview' && (
                  <OverviewTab
                    bridge={bridge} env={env} activeBox4={activeBox4} activeConfigFile={activeConfigFile}
                    rawConfig={rawConfig} analysis={analysis}
                    onRefreshEnv={refreshEnvStatus} onSwitchWorkDir={workspace.handleSwitchWorkDir}
                    isDirty={isDirty} saving={saving} onActivateProfile={workspace.handleActivateProfile}
                    onQuickFix={(f) => void handleQuickFix(f)} onNavigateTab={setTab} onNotify={notify}
                  />
                )}
                {tab === 'rules' && (
                  <RulesTab
                    rawConfig={rawConfig} analysis={analysis} localRuleSets={localRuleSets}
                    localRuleSetMeta={localRuleSetMeta} companionsLoading={companionsLoading}
                    workspaceEpoch={workspaceEpoch} onSaveLocalRuleSet={handleSaveLocalRuleSet}
                    onUpdateConfig={updateConfig} onNotify={notify}
                  />
                )}
                {tab === 'providers' && (
                  <ProvidersTab
                    bridge={bridge} rawConfig={rawConfig} analysis={analysis} providerFiles={providerFiles}
                    companionsLoading={companionsLoading} workspaceEpoch={workspaceEpoch}
                    expectedWorkDir={expectedWorkDir} configFiles={configFiles}
                    activeConfigFile={activeConfigFile} onProviderFetched={handleProviderFetched}
                    onUpdateConfig={updateConfig} onSaveLocalProvider={saveLocalProvider} onNotify={notify}
                  />
                )}
                {tab === 'features' && (
                  <FeaturesTab bridge={bridge} rawConfig={rawConfig} env={env} activeBox4={activeBox4} analysis={analysis}
                    expectedWorkDir={expectedWorkDir} workspaceEpoch={workspaceEpoch}
                    onRefreshEnv={refreshEnvStatus} onUpdateConfig={updateConfig} onNotify={notify} />
                )}
                {tab === 'code' && (
                  <CodeChunkBoundary fallback={<CodeChunkFallback file={activeConfigFile} text={rawConfig} onUpdate={updateConfig} onNotify={notify} />}>
                    <CodeTab
                      activeConfigFile={activeConfigFile} savedConfig={savedConfig} rawConfig={rawConfig} analysis={analysis}
                      checkResult={checkResult} checking={checking} backups={backups}
                      onUpdateConfig={updateConfig}
                      onResetDraft={workspace.handleResetDraft} isMainBackup={workspace.isMainBackup}
                      onRunCheck={handleRunCheck} onImportFile={handleUniversalImport}
                      onLoadBackups={workspace.loadBackups}
                      onRestoreBackup={handleRestoreBackup} onNotify={notify}
                    />
                  </CodeChunkBoundary>
                )}
              </Suspense>
            </ViewBoundary>
          )}
        </main>
      </div>

      <AppNav tab={tab} lang={lang} errCount={errCount} variant="bottom" onSelect={setTab} />
    </div>
  );
};
