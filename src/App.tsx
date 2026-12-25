import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPlatformBridge } from './adapters/bridge';
import { analyzeConfig, parseProviderFile } from './core/analyzer';
import { importExternalFile, readCompanionFiles } from './core/workspaceLoader';
import type {
  BackupEntry,
  Box4ConfigInfo,
  CheckResult,
  EnvInfo,
  LintIssue,
  ParsedProviderFile,
  PlatformBridge
} from './core/types';
import { AppHeader, type AccentId } from './components/AppHeader';
import { AppNav, type TabId } from './components/AppNav';
import { useDialog } from './components/DialogProvider';
import { OverviewTab } from './components/OverviewTab';
import { useConfigHistory } from './hooks/useConfigHistory';

const RulesTab = lazy(() => import('./components/RulesTab').then((m) => ({ default: m.RulesTab })));
const ProvidersTab = lazy(() => import('./components/ProvidersTab').then((m) => ({ default: m.ProvidersTab })));
const FeaturesTab = lazy(() => import('./components/FeaturesTab').then((m) => ({ default: m.FeaturesTab })));
const CodeTab = lazy(() => import('./components/CodeTab').then((m) => ({ default: m.CodeTab })));
// One-click fixes pull in all presets; keep them off the first screen and warm them after load
const loadQuickFix = () => import('./core/quickFixRunner');

const ACCENTS: AccentId[] = ['default', 'blue', 'sage', 'amber'];

const safeGetStorage = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const safeSetStorage = (key: string, val: string) => { try { localStorage.setItem(key, val); } catch { /* ignore */ } };

export const App: React.FC = () => {
  const { confirm, prompt } = useDialog();
  const [bridge, setBridge] = useState<PlatformBridge | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [importedBox4, setImportedBox4] = useState<Box4ConfigInfo | null>(null);
  const [tab, setTab] = useState<TabId>('overview');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (safeGetStorage('sb_theme') === 'light' ? 'light' : 'dark'));
  const [accent, setAccent] = useState<AccentId>(() => {
    const saved = safeGetStorage('sb_accent') as AccentId | null;
    return saved && ACCENTS.includes(saved) ? saved : 'default';
  });
  const [lang, setLang] = useState<'zh' | 'en'>(() => (safeGetStorage('sb_lang') === 'en' ? 'en' : 'zh'));

  const [activeConfigFile, setActiveConfigFile] = useState('config.json');
  const [configFiles, setConfigFiles] = useState<string[]>(['config.json']);
  const [localRuleSets, setLocalRuleSets] = useState<Record<string, any>>({});
  const [providerFiles, setProviderFiles] = useState<Record<string, ParsedProviderFile>>({});
  const [backups, setBackups] = useState<BackupEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);

  const bridgeRef = useRef<PlatformBridge | null>(null);
  const activeConfigRef = useRef(activeConfigFile);
  activeConfigRef.current = activeConfigFile;
  const saveTriggerRef = useRef<() => void>(() => {});
  const dragDepthRef = useRef(0);

  const {
    savedConfig, setSavedConfig, rawConfig, undoCount, redoCount,
    isDirty, isDirtyRef, resetHistory, updateConfig, handleUndo, handleRedo
  } = useConfigHistory({ saving, loading, onSaveShortcut: () => saveTriggerRef.current() });

  const notify = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok });
    bridgeRef.current?.toast?.(msg);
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

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3600);
    return () => clearTimeout(t);
  }, [toast]);

  const applyCompanionFiles = useCallback(async (b: PlatformBridge, cfgText: string, b4: Box4ConfigInfo | null | undefined, overrideFiles?: Record<string, string>) => {
    const res = await readCompanionFiles(b, cfgText, b4, overrideFiles);
    setLocalRuleSets(res.localRuleSets);
    setProviderFiles(res.providerFiles);
  }, []);

  const loadWorkspace = useCallback(async (b: PlatformBridge, silent = false, targetFile?: string) => {
    if (!silent) setLoading(true);
    try {
      const desired = targetFile || activeConfigRef.current || 'config.json';
      // Read the likely config in parallel with env discovery instead of after it
      const earlyRead = b.readFile(desired).then((r) => r.content);
      earlyRead.catch(() => undefined);
      const envInfo = await b.getEnv();
      setEnv(envInfo);
      setImportedBox4(null);
      const discovered = envInfo.configFiles?.length
        ? envInfo.configFiles
        : (await b.listConfigFiles?.().catch(() => ['config.json'])) || ['config.json'];
      setConfigFiles(discovered);
      const chosen = discovered.includes(desired) ? desired : (discovered[0] || 'config.json');
      setActiveConfigFile(chosen);
      let cfgText = '';
      try { cfgText = chosen === desired ? await earlyRead : (await b.readFile(chosen)).content; }
      catch (e: any) { notify(`未读取到 ${chosen}：${e?.message || e}`, false); }
      setSavedConfig(cfgText);
      resetHistory(cfgText);
      setCheckResult(null);
      // Overview only needs the config itself; show it now and let rule-set / provider files and backups stream in
      if (!silent) setLoading(false);
      const [, backupList] = await Promise.all([
        applyCompanionFiles(b, cfgText, envInfo.box4),
        b.listBackups().catch(() => [] as BackupEntry[])
      ]);
      setBackups(backupList);
    } catch (e: any) {
      notify(`加载工作区失败：${e?.message || e}`, false);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [applyCompanionFiles, notify, resetHistory]);

  const refreshEnvStatus = useCallback(async (b: PlatformBridge, forceReload = false) => {
    try {
      if (forceReload || !isDirtyRef.current) { await loadWorkspace(b, true); return; }
      const envInfo = await b.getEnv();
      setEnv(envInfo);
      if (envInfo.box4) setImportedBox4(null);
      const discovered = envInfo.configFiles?.length
        ? envInfo.configFiles
        : (await b.listConfigFiles?.().catch(() => ['config.json'])) || ['config.json'];
      setConfigFiles(discovered);
      setBackups(await b.listBackups().catch(() => []));
    } catch (e: any) {
      notify(`刷新环境状态失败：${e?.message || e}`, false);
    }
  }, [loadWorkspace, notify]);

  useEffect(() => {
    let alive = true;
    createPlatformBridge().then((b) => {
      if (!alive) return;
      bridgeRef.current = b;
      setBridge(b);
      void loadWorkspace(b, false, 'config.json').then(() => { void loadQuickFix(); });
    });
    return () => { alive = false; };
  }, [loadWorkspace]);

  const activeBox4 = env?.box4 ?? importedBox4;
  const analysis = useMemo(() => analyzeConfig(rawConfig, activeBox4), [rawConfig, activeBox4]);
  const errCount = analysis.issues.filter((i) => i.severity === 'error').length;

  const handleRunCheck = useCallback(async () => {
    if (!bridge) return;
    setChecking(true);
    try {
      const res = await bridge.checkConfig(rawConfig);
      setCheckResult(res);
      notify(res.ok ? 'sing-box check 通过' : 'sing-box check 发现错误，请查看源码页详情', res.ok);
    } catch (e: any) {
      notify(`预检执行异常: ${e?.message || e}`, false);
    } finally {
      setChecking(false);
    }
  }, [bridge, rawConfig, notify]);

  const handleSaveConfig = useCallback(async () => {
    if (!bridge) return;
    if (analysis.syntaxErrors.length > 0) { notify('存在 JSONC 语法错误，已阻止保存', false); setTab('code'); return; }
    setSaving(true);
    try {
      const res = await bridge.writeFile(activeConfigFile, rawConfig, { backup: true, checkBeforeWrite: true });
      if (res.check) setCheckResult(res.check);
      if (!res.ok) { notify(res.error || '保存失败（内核预检未通过）', false); setTab('code'); return; }
      setSavedConfig(rawConfig);
      if (!configFiles.includes(activeConfigFile)) setConfigFiles((prev) => [...prev, activeConfigFile]);
      setBackups(await bridge.listBackups().catch(() => []));
      notify(res.backupName ? `已保存 ${activeConfigFile}（已备份 ${res.backupName}）` : `已保存 ${activeConfigFile}`);
    } catch (e: any) {
      notify(`保存异常: ${e?.message || e}`, false);
    } finally {
      setSaving(false);
    }
  }, [bridge, analysis.syntaxErrors.length, activeConfigFile, rawConfig, configFiles, notify]);
  saveTriggerRef.current = () => void handleSaveConfig();

  const handleSwitchConfigFile = async (nextFile: string) => {
    if (!bridge || nextFile === activeConfigFile) return;
    if (isDirty) {
      const ok = await confirm({
        title: '放弃未保存草稿',
        message: `当前 ${activeConfigFile} 有未保存修改，确定切换至 ${nextFile} 并放弃未保存草稿？`,
        danger: true,
        confirmLabel: '确认切换'
      });
      if (!ok) return;
    }
    await loadWorkspace(bridge, false, nextFile);
    notify(`已切换当前配置文件为 ${nextFile}`);
  };

  const handleSaveAsNewConfig = async () => {
    if (!bridge) return;
    const input = await prompt({ title: '另存为新配置文件', message: '请输入新配置文件名（保存在当前工作目录）：', defaultValue: 'config.custom.json' });
    if (!input?.trim()) return;
    let clean = input.trim().replace(/[/\\]/g, '_').replace(/\.\./g, '');
    if (!/\.(json|jsonc)$/i.test(clean) && !/^config\.json/i.test(clean)) clean += '.json';
    if (analysis.syntaxErrors.length > 0) { notify('当前草稿存在 JSONC 语法错误，请先修复后再另存', false); setTab('code'); return; }
    setSaving(true);
    try {
      const res = await bridge.writeFile(clean, rawConfig, { backup: true, checkBeforeWrite: true });
      if (res.check) setCheckResult(res.check);
      if (!res.ok) { notify(res.error || `另存 ${clean} 失败`, false); return; }
      setActiveConfigFile(clean);
      setSavedConfig(rawConfig);
      setConfigFiles((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      notify(`已另存并切换至 ${clean}`);
    } catch (e: any) { notify(`另存失败: ${e?.message || e}`, false); }
    finally { setSaving(false); }
  };

  const handleUniversalImport = useCallback(async (file: File) => {
    if (!bridge) return;
    await importExternalFile(bridge, file, {
      loadWorkspace,
      setImportedBox4,
      updateConfig,
      applyCompanions: (cfgText, b4, files) => applyCompanionFiles(bridge, cfgText, b4, files),
      notify
    });
  }, [bridge, loadWorkspace, updateConfig, applyCompanionFiles, notify]);

  const handleSaveLocalRuleSet = async (tag: string, data: any): Promise<boolean> => {
    if (!bridge) return false;
    const rs = analysis.expandedRuleSets.find((r) => r.tag === tag);
    const rel = (rs?.path || `./source/${tag}.json`).replace(/^\.\//, '');
    try {
      const res = await bridge.writeFile(rel, JSON.stringify(data, null, 2) + '\n', { backup: true, checkBeforeWrite: false });
      if (res.ok) { setLocalRuleSets((prev) => ({ ...prev, [tag]: data })); notify(`已保存 ${rel}（本地规则集热生效）`); return true; }
      notify(res.error || `保存 ${rel} 失败`, false);
      return false;
    } catch (e: any) { notify(`保存 ${rel} 异常: ${e?.message || e}`, false); return false; }
  };

  const handleSaveLocalProvider = async (relPath: string, outbounds: Record<string, any>[]): Promise<boolean> => {
    if (!bridge) return false;
    const text = JSON.stringify({ outbounds }, null, 2) + '\n';
    try {
      const res = await bridge.writeFile(relPath, text, { backup: true, checkBeforeWrite: false });
      if (res.ok) {
        const prov = (analysis.parsed?.[analysis.providerFieldKey] || []).find((p: any) => String(p?.path || '').replace(/^\.\//, '') === relPath);
        setProviderFiles((prev) => ({ ...prev, [prov?.tag || 'R2']: parseProviderFile(text) }));
        notify(`已保存 ${relPath}（共 ${outbounds.length} 个节点）`);
        return true;
      }
      notify(res.error || `保存 ${relPath} 失败`, false);
      return false;
    } catch (e: any) { notify(`保存 ${relPath} 异常: ${e?.message || e}`, false); return false; }
  };

  const handleQuickFix = async (fix: NonNullable<LintIssue['fixable']>) => {
    if (fix === 'set-box4-core-mode') {
      if (env?.box4 && bridge?.updateBox4Settings) {
        const r = await bridge.updateBox4Settings({ PROXY_MODE: 3 });
        if (r.ok) { await refreshEnvStatus(bridge); notify(r.message || '已将 tproxy.conf 切换为 PROXY_MODE=3 (Core 模式)'); }
        else notify(r.error || '更新 tproxy.conf 失败', false);
      } else if (importedBox4) {
        setImportedBox4({ ...importedBox4, proxyMethod: 'CORE', rawProxyModeNum: 3, raw: { ...importedBox4.raw, PROXY_MODE: '3' } });
        notify('已在虚拟 box4 上下文中切换为 PROXY_MODE=3 (Core 模式)');
      }
      return;
    }
    const { runConfigQuickFix } = await loadQuickFix();
    const res = runConfigQuickFix(rawConfig, fix, activeBox4);
    if (!res.changed) { notify('当前配置无需修改或未匹配目标项', false); return; }
    updateConfig(res.next);
    if (res.message) notify(res.message);
  };

  const handleRestoreBackup = async (name: string) => {
    if (!bridge) return;
    if (/^(?:source|ruleset)[_/]/i.test(name)) {
      const ok = await confirm({
        title: '确认载入非主配置备份',
        message: `备份「${name}」来自本地规则集或订阅目录，不是主配置文件 ${activeConfigFile}。\n确定要将其内容载入主配置草稿区吗？`,
        danger: true,
        confirmLabel: '仍要载入草稿'
      });
      if (!ok) return;
    }
    try {
      updateConfig(await bridge.readBackup(name));
      notify(`已将备份 ${name} 载入草稿，可先查看 Diff 再点保存`);
    } catch (e: any) { notify(`读取备份失败: ${e?.message || e}`, false); }
  };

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

      <AppHeader
        env={env} lang={lang} theme={theme} accent={accent} activeConfigFile={activeConfigFile} configFiles={configFiles}
        loading={loading} saving={saving} checking={checking} isDirty={isDirty}
        canUndo={undoCount > 0} canRedo={redoCount > 0}
        onSwitchConfigFile={(f) => void handleSwitchConfigFile(f)}
        onUndo={handleUndo} onRedo={handleRedo} onSaveAs={() => void handleSaveAsNewConfig()}
        onImportFile={(f) => void handleUniversalImport(f)}
        onToggleLang={() => setLang((l) => { const nx = l === 'zh' ? 'en' : 'zh'; safeSetStorage('sb_lang', nx); return nx; })}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onCycleAccent={() => setAccent((a) => ACCENTS[(ACCENTS.indexOf(a) + 1) % ACCENTS.length])}
        onRunCheck={() => void handleRunCheck()} onSave={() => void handleSaveConfig()}
      />

      {toast && <div className={`toast ${toast.ok ? 'toast-ok' : 'toast-err'}`} role="status" aria-live="polite">{toast.msg}</div>}

      <div className="layout-body">
        <AppNav tab={tab} lang={lang} errCount={errCount} variant="sidebar" onSelect={setTab} />

        <main className="main-content">
          {loading || !bridge ? (
            <div className="card"><div className="muted">{lang === 'en' ? 'Detecting environment and loading sing-box config…' : '正在探测运行环境并读取 sing-box 配置…'}</div></div>
          ) : (
            <Suspense fallback={<div className="card"><div className="muted">{lang === 'en' ? 'Loading view…' : '正在加载视图…'}</div></div>}>
              {tab === 'overview' && (
                <OverviewTab
                  bridge={bridge} env={env} activeBox4={activeBox4} activeConfigFile={activeConfigFile}
                  rawConfig={rawConfig} analysis={analysis}
                  onRefreshEnv={(force) => refreshEnvStatus(bridge, Boolean(force))}
                  onProfileActivated={(content) => { setSavedConfig(content); resetHistory(content); setCheckResult(null); void loadWorkspace(bridge, true); }}
                  onQuickFix={(f) => void handleQuickFix(f)} onNavigateTab={setTab} onNotify={notify}
                />
              )}
              {tab === 'rules' && (
                <RulesTab rawConfig={rawConfig} analysis={analysis} localRuleSets={localRuleSets} onSaveLocalRuleSet={handleSaveLocalRuleSet} onUpdateConfig={updateConfig} onNotify={notify} />
              )}
              {tab === 'providers' && (
                <ProvidersTab
                  bridge={bridge} rawConfig={rawConfig} analysis={analysis} providerFiles={providerFiles}
                  onProviderFetched={(tag, parsed) => setProviderFiles((prev) => ({ ...prev, [tag]: parsed }))}
                  onUpdateConfig={updateConfig} onSaveLocalProvider={handleSaveLocalProvider} onNotify={notify}
                />
              )}
              {tab === 'features' && (
                <FeaturesTab bridge={bridge} rawConfig={rawConfig} env={env} activeBox4={activeBox4} analysis={analysis} onRefreshEnv={() => refreshEnvStatus(bridge)} onUpdateConfig={updateConfig} onNotify={notify} />
              )}
              {tab === 'code' && (
                <CodeTab
                  activeConfigFile={activeConfigFile} savedConfig={savedConfig} rawConfig={rawConfig} analysis={analysis}
                  checkResult={checkResult} checking={checking} backups={backups}
                  onUpdateConfig={updateConfig}
                  onResetDraft={() => { setImportedBox4(null); updateConfig(savedConfig); notify('已恢复到磁盘已保存版本'); }}
                  onRunCheck={handleRunCheck} onImportFile={handleUniversalImport}
                  onLoadBackups={async () => setBackups(await bridge.listBackups())}
                  onRestoreBackup={handleRestoreBackup} onNotify={notify}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>

      <AppNav tab={tab} lang={lang} errCount={errCount} variant="bottom" onSelect={setTab} />
    </div>
  );
};
