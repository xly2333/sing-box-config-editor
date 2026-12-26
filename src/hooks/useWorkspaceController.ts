import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPlatformBridge } from '../adapters/bridge';
import { isWorkspaceConflict } from '../adapters/httpBridge';
import { isConfigPath } from '../adapters/workspaceConfig';
import { useDialog } from '../components/DialogProvider';
import { analyzeConfig } from '../core/analyzer';
import { bundleProviderMeta, updateProviderMeta } from '../core/providerLint';
import type { ProviderFileMeta } from '../core/types';
import { normalizeUtf8Lf } from '../core/jsonc';
import { sameDirectory, WorkspaceMismatch } from '../core/workspaceRead';
import type { Box4ConfigInfo, CheckResult, EnvInfo, PlatformBridge } from '../core/types';
import { useConfigHistory } from './useConfigHistory';
import { changeDirectory, discover, readSnapshot, workspaceBridge } from './useWorkspaceBridge';
import { useWorkspaceCompanions } from './useWorkspaceCompanions';
import { useWorkspaceOps } from './useWorkspaceOps';

type Identity = { dir: string; file: string; revision: number };

export function useWorkspaceController(showCode: () => void, createBridge = createPlatformBridge, lang: 'zh' | 'en' = 'zh') {
  const { confirm, prompt } = useDialog();
  const [source, setSource] = useState<PlatformBridge | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [activeConfigFile, setFile] = useState('config.json');
  const [configFiles, setFiles] = useState(['config.json']);
  const [importedBox4, setImportedBox4] = useState<Box4ConfigInfo | null>(null);
  const [overrides, setOverrides] = useState<Record<string, string>>();
  const [companionFiles, setCompanionFiles] = useState<ProviderFileMeta[]>([]);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const readRetries = useRef(0);
  const [check, setCheck] = useState<{ epoch: number; revision: number; result?: CheckResult }>();
  const [failure, setFailure] = useState('');
  const [workspaceEpoch, setEpoch] = useState(0);
  const workspaceEpochRef = useRef(0);
  const busyLockRef = useRef<'load' | 'save' | 'profile' | null>('load');
  const refreshId = useRef(0);
  const checkId = useRef(0);
  const sourceRef = useRef(source);
  const expectedWorkDir = env?.workDir ?? '';
  const history = useConfigHistory({
    loading, saving, onSaveShortcut: () => void handleSaveConfig(),
    onUndo: guardedUndo, onRedo: guardedRedo
  });
  const { rawConfig, savedConfig, isDirty, revision, resetHistory } = history;
  const identity: Identity = { dir: expectedWorkDir, file: activeConfigFile, revision };
  const latest = useRef(identity);
  // A synchronous action in the same batch must see a queued edit, even
  // before React publishes the next history revision (including no-op edits).
  const queued = useRef(0);
  const [committed, setCommitted] = useState(0);
  useLayoutEffect(() => { latest.current = identity; });
  const activeBox4 = env?.box4 ?? importedBox4;
  const analysis = useMemo(() => {
    try { return analyzeConfig(rawConfig, activeBox4, { lang, companionFiles }); }
    catch {
      const fallback = analyzeConfig('null');
      fallback.issues[0].title = '无法分析配置结构，请在源码页修复';
      fallback.issues[0].detail = '部分字段格式异常，已保留原文并暂停写入。';
      return fallback;
    }
  }, [rawConfig, activeBox4, lang, companionFiles]);

  const notify = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok });
    sourceRef.current?.toast?.(msg);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3600);
    return () => clearTimeout(timer);
  }, [toast]);

  function advance() {
    const epoch = ++workspaceEpochRef.current;
    readRetries.current = 0;
    setRetrying(false);
    setCompanionFiles([]);
    setEpoch(epoch);
    setCheck(undefined);
    return epoch;
  }
  function sameFile(epoch = workspaceEpoch) {
    return workspaceEpochRef.current === epoch && latest.current.dir === expectedWorkDir &&
      latest.current.file === activeConfigFile;
  }
  function current(epoch = workspaceEpoch) {
    return sameFile(epoch) && queued.current === committed && latest.current.revision === revision;
  }
  function writable() { return !busyLockRef.current && !readRetries.current && !failure; }
  function canApply() { return current() && writable(); }

  // Parallel companions can retry independently. A late completion must
  // never unlock the next workspace or another pending retry.
  function beginReadRetry() {
    if (!sameFile()) throw new WorkspaceMismatch();
    readRetries.current++;
    setRetrying(true);
    return () => {
      if (sameFile() && --readRetries.current === 0) setRetrying(false);
    };
  }

  function lockWorkspace(message: string) {
    if (failure || !sameFile()) return;
    advance();
    setFailure(message);
  }
  const bridge = useMemo(() => source && workspaceBridge(source, expectedWorkDir, activeConfigFile,
    () => sameFile() && writable(), beginReadRetry, lockWorkspace),
    [source, expectedWorkDir, activeConfigFile, workspaceEpoch, failure]);

  function updateConfig(next: Parameters<typeof history.updateConfig>[0]) {
    if (!sameFile() || latest.current.revision !== revision ||
      busyLockRef.current === 'load' || busyLockRef.current === 'profile') return;
    if (typeof next !== 'function' && (queued.current !== committed || next === rawConfig)) return;
    // Let the history updater compose functional edits against the queued state.
    setCommitted(++queued.current);
    history.updateConfig(next);
  }

  function reset(text: string, file: string, info: EnvInfo, files: string[]) {
    setEnv(info);
    setFiles(files.includes(file) ? files : [file, ...files]);
    setFile(file);
    setImportedBox4(null);
    setOverrides(undefined);
    resetHistory(normalizeUtf8Lf(text), revision);
    setFailure('');
  }

  async function load(b: PlatformBridge, target?: string, directory?: string) {
    busyLockRef.current = 'load';
    const epoch = advance();
    setLoading(true);
    let moved = '';
    let mixed = false;
    try {
      if (directory) {
        const result = await changeDirectory(b, directory, expectedWorkDir);
        if (!result.ok || !result.workDir) throw new Error('后端未切换目录');
        moved = result.workDir;
        if (!current(epoch)) return;
      }
      const desired = target ?? activeConfigFile;
      const expected = moved || (failure && !target ? '' : expectedWorkDir);
      // Keep both requests parallel. Only a mixed snapshot gets one fresh pair.
      for (let attempt = 0; attempt < 2; attempt++) {
        const early = b.readFile(desired);
        void early.catch(() => {});
        const { info, files } = await discover(b);
        if (!current(epoch)) return;
        if (expected && !sameDirectory(info.workDir, expected)) {
          setFailure('后端工作目录已改变，已暂停写入。重新加载将读取后端当前目录。');
          throw new Error('工作目录不匹配');
        }
        const chosen = target || (files.includes(desired) ? desired : files[0]);
        try {
          const read = chosen === desired ? early : b.readFile(chosen);
          const { content } = await readSnapshot(b, read, info.workDir, mixed);
          if (!current(epoch)) return;
          if (typeof content !== 'string') throw new Error('文件内容无效');
          reset(content, chosen, info, files);
          if (directory || target) notify('已切换至 ' + chosen);
          return;
        } catch (e) {
          if (!current(epoch)) return;
          if (!(e instanceof WorkspaceMismatch) || attempt > 0) throw e;
          mixed = true;
        }
      }
    } catch (e: any) {
      if (!current(epoch)) return;
      let message = '工作区读取失败，已保留原草稿：' + e.message;
      if (moved && expectedWorkDir && moved !== expectedWorkDir) {
        try {
          const rollback = await changeDirectory(b, expectedWorkDir, moved);
          if (!rollback.ok || rollback.workDir !== expectedWorkDir) throw new Error();
        } catch {
          message += '。目录无法回退，已暂停写入，请重试';
          if (current(epoch)) setFailure(message);
        }
      }
      if (!current(epoch)) return;
      if (!env || mixed || e instanceof WorkspaceMismatch || isWorkspaceConflict(e)) setFailure(message);
      notify(message, false);
    } finally {
      if (workspaceEpochRef.current === epoch) {
        busyLockRef.current = null;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    let alive = true;
    void createBridge().then(b => {
      if (!alive) return;
      sourceRef.current = b;
      setSource(b);
      void load(b);
    }).catch(e => {
      if (alive) {
        setFailure('探测工作区失败：' + e.message);
        setLoading(false);
        busyLockRef.current = null;
      }
    });
    return () => { alive = false; workspaceEpochRef.current++; };
  }, [createBridge]);

  // useConfigHistory also handles global undo/redo. During a destructive
  // transition the old history must stay frozen until the guarded reset.
  useEffect(() => {
    const block = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && ['z', 'y', 's'].includes(e.key.toLowerCase()) &&
        (busyLockRef.current === 'load' || busyLockRef.current === 'profile')) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', block, true);
    return () => window.removeEventListener('keydown', block, true);
  }, []);

  async function switchTo(file?: string, directory?: string) {
    if (!source || !current() || busyLockRef.current || file === activeConfigFile) return;
    if (failure && (file || directory)) return notify('请先重新加载工作区', false);
    if (file !== undefined && !isConfigPath(file)) return notify('配置文件名无效', false);
    if (isDirty && !await confirm({
      title: '放弃未保存草稿', danger: true, confirmLabel: '确认切换',
      message: '切换至 ' + (directory ?? file ?? '后端当前工作区') + ' 将丢弃 ' + activeConfigFile + ' 的未保存草稿。确定切换？'
    })) return;
    if (current() && !busyLockRef.current) await load(source, file, directory);
  }

  const companions = useWorkspaceCompanions({ bridge, workspaceEpoch, revision, loading: loading || !!failure,
    analysis, rawConfig, overrides, configFiles, current, notify,
    onMismatch: lockWorkspace,
    onProviders: files => setCompanionFiles(previous => updateProviderMeta(previous, files)) });

  async function refreshEnvStatus() {
    if (!source || !canApply()) return;
    const id = ++refreshId.current;
    try {
      const { info, files } = await discover(source);
      if (id !== refreshId.current || !canApply()) return;
      if (!sameDirectory(info.workDir, expectedWorkDir)) {
        advance();
        setFailure('后端工作目录已切换，原草稿已保留，已暂停写入。重新加载将读取后端当前目录。');
        return;
      }
      setEnv(info);
      setFiles(files.includes(activeConfigFile) ? files : [activeConfigFile, ...files]);
      void ops.loadBackups();
      companions.reloadCompanions();
    } catch (e: any) {
      if (id === refreshId.current && current()) notify('刷新状态失败：' + e.message, false);
    }
  }

  const ops = useWorkspaceOps({
    source, bridge, workspaceEpoch, loading: loading || !!failure, savedConfig, activeConfigFile, rawConfig, activeBox4,
    virtual: !env?.box4, canApply, current, notify, updateConfig, setImportedBox4, refreshEnvStatus, lang,
    commitDraft(text, box4, files) {
      const meta = bundleProviderMeta(files);
      advance();
      setImportedBox4(box4 ?? null);
      setOverrides(files);
      setCompanionFiles(meta);
      history.updateConfig(text);
    },
    commitBundle({ files, box4, primary, names, meta }) {
      if (!source?.importWorkspaceBundle || !env) throw new Error('离线工作区尚未就绪');
      const info = { ...env, configFiles: names, box4: box4 ?? null };
      source.importWorkspaceBundle(files, box4, primary);
      advance();
      reset(files[primary], primary, info, names);
      setCompanionFiles(meta);
    }
  });

  async function handleRunCheck() {
    if (!bridge || !canApply()) return;
    const id = ++checkId.current;
    setCheck({ epoch: workspaceEpoch, revision });
    try {
      const result = await bridge.checkConfig(rawConfig);
      if (!current() || id !== checkId.current) return;
      setCheck({ epoch: workspaceEpoch, revision, result });
      if (result.skipped) notify('已跳过 sing-box check，未执行内核预检');
      else notify(result.ok ? 'sing-box check 通过' : 'sing-box check 发现错误，请查看源码页详情', result.ok);
    } catch (e: any) {
      if (current() && id === checkId.current) {
        setCheck(undefined);
        notify('预检执行异常：' + e.message, false);
      }
    }
  }

  async function handleSaveConfig(asNew = false) {
    if (!source || !canApply()) return;
    if (analysis.syntaxErrors.length || !analysis.parsed) {
      notify('保存需要语法正确且顶层为对象的 JSONC 配置', false);
      return showCode();
    }
    let target = activeConfigFile;
    if (asNew) {
      const input = await prompt({ title: '另存为新配置文件', message: '请输入当前目录下的配置文件名', defaultValue: 'config.custom.json' });
      if (!input?.trim() || !canApply()) return;
      target = input.trim();
      if (!/\.jsonc?$/i.test(target) && !/^config\.json/i.test(target)) target += '.json';
      if (/[/\\:]/.test(target) || !isConfigPath(target)) return notify('配置文件名无效', false);
      if (configFiles.some(f => f.toLowerCase() === target.toLowerCase()) && !await confirm({
        title: '覆盖已有配置', danger: true, confirmLabel: '确认覆盖', message: target + ' 已存在，确定备份并覆盖？'
      })) return;
    }
    if (!canApply()) return;
    busyLockRef.current = 'save';
    setSaving(true);
    const epoch = workspaceEpoch;
    try {
      const writer = workspaceBridge(source, expectedWorkDir, activeConfigFile, current, beginReadRetry, lockWorkspace);
      const r = await writer.writeFile(target, rawConfig, { backup: true, checkBeforeWrite: true });
      if (!sameFile(epoch)) return;
      if (!r.ok) {
        if (current() && r.check) setCheck({ epoch, revision, result: r.check });
        notify(r.error || '配置保存失败', false);
        if (current()) showCode();
        return;
      }
      setFiles(prev => prev.includes(target) ? prev : [...prev, target]);
      const changed = !current();
      let savedEpoch = epoch;
      if (target !== activeConfigFile) {
        if (changed) return notify('已另存，编辑期间草稿有变化，仍停留在原文件');
        savedEpoch = advance();
        setFile(target);
        setOverrides(undefined);
      }
      // A same-file save acknowledges exactly the submitted snapshot. Edits
      // made in flight remain in the draft and still compare against disk.
      history.setSavedConfig(rawConfig, changed ? undefined : revision);
      if (!changed && r.check) setCheck({ epoch: savedEpoch, revision: revision + Number(savedConfig !== rawConfig), result: r.check });
      notify((asNew ? '已另存 ' : '已保存 ') + target + (r.backupName ? '（已备份）' : ''));
    } catch (e: any) {
      if (sameFile(epoch)) notify('保存失败：' + e.message, false);
    } finally {
      busyLockRef.current = null;
      setSaving(false);
    }
  }

  async function handleActivateProfile(name: string) {
    if (!source?.activateProfile || !env || !canApply()) return;
    busyLockRef.current = 'profile';
    setSaving(true);
    try {
      const writer = workspaceBridge(source, expectedWorkDir, activeConfigFile, current, beginReadRetry, lockWorkspace);
      const activate = writer.activateProfile!;
      let result = await activate(name, activeConfigFile, { expectedWorkDir });
      if (!current()) return;
      if (!result.ok && (result.needsConfirm || result.skipped || result.check?.skipped)) {
        if (!await confirm({
          title: '无法执行内核预检', danger: true, confirmLabel: '跳过预检并激活',
          message: '当前内核不可用，无法执行 sing-box check。配置可能无法启动。确定跳过预检并覆盖 ' + activeConfigFile + '？'
        }) || !current()) return;
        result = await activate(name, activeConfigFile, { forceSkipCheck: true, expectedWorkDir });
      }
      if (!current()) return;
      if (!result.ok || typeof result.content !== 'string') return notify(result.error || '激活失败', false);
      advance();
      reset(result.content, activeConfigFile, env, configFiles);
      notify('已将方案「' + name + '」应用到 ' + activeConfigFile);
    } catch (e: any) {
      if (current()) notify('激活失败：' + e.message, false);
    } finally {
      busyLockRef.current = null;
      setSaving(false);
    }
  }

  function guardedUndo() {
    if (!current() || busyLockRef.current || history.undoCount === 0) return;
    setCommitted(++queued.current);
    history.handleUndo();
  }
  function guardedRedo() {
    if (!current() || busyLockRef.current || history.redoCount === 0) return;
    setCommitted(++queued.current);
    history.handleRedo();
  }

  const validCheck = check?.epoch === workspaceEpoch && check.revision === revision ? check : undefined;
  return {
    ...companions, ...ops, workspaceEpoch, expectedWorkDir, env, bridge, configFiles, activeConfigFile,
    rawConfig, savedConfig, activeBox4, analysis, revision, isDirty, toast, loading, saving: saving || retrying, failure,
    checking: !!validCheck && !validCheck.result, checkResult: validCheck?.result ?? null,
    undoCount: history.undoCount, redoCount: history.redoCount, updateConfig,
    handleUndo: guardedUndo, handleRedo: guardedRedo,
    notify: (msg: string, ok?: boolean) => { if (sameFile() && latest.current.revision === revision) notify(msg, ok); },
    refreshEnvStatus, handleRunCheck, handleSaveConfig, handleActivateProfile,
    handleSaveAsNewConfig: () => handleSaveConfig(true),
    handleSwitchConfigFile: (file: string) => switchTo(file),
    handleSwitchWorkDir: (dir: string) => switchTo(undefined, dir.trim()),
    retryLoad: () => source ? switchTo() : window.location.reload(),
    handleResetDraft: () => {
      if (!canApply()) return;
      advance();
      setOverrides(undefined);
      setImportedBox4(null);
      history.updateConfig(savedConfig);
    }
  };
}
