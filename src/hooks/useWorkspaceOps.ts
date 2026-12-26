import { useEffect, useRef, useState } from 'react';
import { useDialog } from '../components/DialogProvider';
import { importExternalFile, readCompanionFiles } from '../core/workspaceLoader';
import { configPaths, requirePrimary } from '../adapters/workspaceConfig';
import { bundleProviderMeta } from '../core/providerLint';
import { normalizeUtf8Lf } from '../core/jsonc';
import type { BackupEntry, Box4ConfigInfo, LintFixAction, PlatformBridge } from '../core/types';

type Bundle = {
  files: Record<string, string>;
  box4?: Box4ConfigInfo | null;
  primary?: string;
};

interface Props {
  lang: 'zh' | 'en';
  source: PlatformBridge | null;
  bridge: PlatformBridge | null;
  workspaceEpoch: number;
  loading: boolean;
  savedConfig: string;
  activeConfigFile: string;
  rawConfig: string;
  activeBox4: Box4ConfigInfo | null;
  virtual: boolean;
  canApply: () => boolean;
  current: () => boolean;
  notify: (message: string, ok?: boolean) => void;
  commitDraft: (text: string, box4?: Box4ConfigInfo | null, files?: Record<string, string>) => void;
  commitBundle: (bundle: Bundle & {
    primary: string; names: string[]; meta: ReturnType<typeof bundleProviderMeta>;
  }) => void;
  updateConfig: (text: string) => void;
  setImportedBox4: (info: Box4ConfigInfo) => void;
  refreshEnvStatus: () => Promise<void>;
}

export function useWorkspaceOps({
  source, bridge, workspaceEpoch, loading, savedConfig, activeConfigFile, rawConfig, activeBox4, virtual,
  current, canApply, notify, commitDraft, commitBundle, updateConfig, setImportedBox4, refreshEnvStatus, lang
}: Props) {
  const { confirm } = useDialog();
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const request = useRef(0);
  const draftOp = useRef(0);

  async function loadBackups() {
    if (!bridge || loading || !current()) return;
    const id = ++request.current;
    try {
      const list = await bridge.listBackups();
      if (id === request.current && current()) setBackups(list);
    } catch (e: any) {
      if (id === request.current && current()) notify('获取备份失败：' + e.message, false);
    }
  }

  useEffect(() => {
    setBackups([]);
    void loadBackups();
    return () => { request.current++; };
  }, [workspaceEpoch, loading, bridge, savedConfig]);

  // Backends flatten slashes into underscores. Only a known unambiguous
  // active filename and a recognized timestamp can bypass the warning.
  function isMainBackup(name: string) {
    return !/[/\\_]/.test(activeConfigFile) && name.startsWith(activeConfigFile + '.') &&
      /^\.\d{8}-\d{6}(?:\.?\d{3})?(?:-\d+)?\.bak$/.test(name.slice(activeConfigFile.length));
  }

  async function handleRestoreBackup(name: string) {
    if (!bridge || !canApply()) return;
    const id = ++draftOp.current;
    if (!isMainBackup(name) && !await confirm({
      title: '确认载入非主配置备份', danger: true, confirmLabel: '仍要载入草稿',
      message: '备份「' + name + '」可能来自规则集、订阅或其他配置。确定载入 ' + activeConfigFile + ' 的草稿区？'
    })) return;
    if (!canApply() || id !== draftOp.current) return;
    try {
      const text = await bridge.readBackup(name);
      if (!canApply() || id !== draftOp.current) return;
      if (typeof text !== 'string') throw new Error('备份内容无效');
      commitDraft(normalizeUtf8Lf(text));
      notify('已将备份载入草稿，可先查看 Diff 再保存');
    } catch (e: any) {
      if (current() && id === draftOp.current) notify('读取备份失败：' + e.message, false);
    }
  }

  async function handleUniversalImport(file: File) {
    if (!source || !bridge || !canApply()) return;
    const id = ++draftOp.current;
    const offlineZip = source.importWorkspaceBundle && /\.zip$/i.test(file.name);
    if (offlineZip && !await confirm({
      title: '替换离线工作区', danger: true, confirmLabel: '确认导入',
      message: '导入将替换当前离线文件和备份，未保存草稿会丢失。确定继续？'
    })) return;
    if (!canApply() || id !== draftOp.current) return;
    // The loader calls importWorkspaceBundle before its callbacks. Stage the
    // bundle here so even the offline file map is untouched until validation.
    let message = '';
    let success = false;
    let bundle: Bundle | undefined;
    let next: string | undefined;
    let box4: Box4ConfigInfo | null = null;
    let overrides: Record<string, string> | undefined;
    const staging: PlatformBridge = { ...bridge, importWorkspaceBundle: offlineZip
      ? (files, box4, primary) => { bundle = { files, box4, primary }; } : undefined };
    await importExternalFile(staging, file, {
      loadWorkspace: async () => {},
      setImportedBox4: b => { box4 = b; },
      updateConfig: text => { next = text; },
      applyCompanions: async (_, __, files) => { overrides = files; },
      notify: (msg, ok = true) => { message = msg; success = ok; }
    });
    if (id !== draftOp.current || !canApply()) return;
    if (!success) return notify(message || '导入失败，原工作区已保留', false);
    try {
      if (bundle) {
        const { files, primary } = bundle;
        if (!primary || typeof files[primary] !== 'string') throw new Error('ZIP 缺少主配置');
        const names = configPaths(Object.keys(files));
        const primaryText = normalizeUtf8Lf(files[primary]);
        requirePrimary(primaryText, primary);
        // Only the new archive can supply companions. Never consult the old workspace.
        const isolated = { ...staging, readFile: async () => {
          throw Object.assign(new Error('ZIP 未包含此文件'), { status: 404 });
        } };
        const result = await readCompanionFiles(isolated, primaryText, bundle.box4, files);
        for (const rule of Object.values(result.localRuleSetMeta ?? {})) {
          if (rule.status === 'parse_error' || rule.status === 'read_error') throw new Error('规则集解析失败：' + rule.relPath);
        }
        for (const file of Object.values(result.providerFiles)) {
          if (file.parseError || (file.loadError && !file.notFound)) throw new Error('订阅文件解析失败：' + file.relPath);
        }
        // This also parses source files not referenced by the selected main config.
        const meta = bundleProviderMeta(files);
        if (id !== draftOp.current || !canApply()) return;
        commitBundle({ ...bundle, primary, names, meta });
      } else if (typeof next === 'string') commitDraft(normalizeUtf8Lf(next), box4, overrides);
      else throw new Error('没有可读取的主配置');
      notify(message);
    } catch (e: any) {
      if (id === draftOp.current && current()) notify('导入失败，原工作区已保留：' + e.message, false);
    }
  }

  async function handleQuickFix(fix: LintFixAction) {
    if (!bridge || !canApply()) return;
    try {
      if (fix === 'set-box4-core-mode') {
        if (activeBox4?.proxyMethod === 'CORE' || activeBox4?.rawProxyModeNum === 3) {
          return notify('Box4 已处于 CORE 模式');
        }
        if (activeBox4 && virtual) {
          setImportedBox4({ ...activeBox4, proxyMethod: 'CORE', rawProxyModeNum: 3, raw: { ...activeBox4.raw, PROXY_MODE: '3' } });
          return notify('虚拟 Box4 已切换为 CORE 模式');
        }
        if (!activeBox4 || !bridge.updateBox4Settings) return notify('当前环境不支持修改 Box4', false);
        const r = await bridge.updateBox4Settings({ PROXY_MODE: 3 });
        if (!current()) return;
        if (!r.ok) return notify(r.error || '更新 tproxy.conf 失败', false);
        notify(r.message || '已切换为 CORE 模式');
        await refreshEnvStatus();
        return;
      }
      const { runConfigQuickFix } = await import('../core/quickFixRunner');
      if (!canApply()) return;
      const res = runConfigQuickFix(rawConfig, fix, activeBox4, lang);
      if (!res.changed) return notify(res.message || '当前配置无需修改', false);
      updateConfig(res.next);
      if (res.message) notify(res.message);
    } catch (e: any) {
      if (current()) notify('修复失败：' + e.message, false);
    }
  }

  return { backups, loadBackups, isMainBackup, handleRestoreBackup, handleUniversalImport, handleQuickFix };
}
