import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { parseClassicalRulesText } from '../core/ruleImport';
import type { CompanionFileStatus, ConfigAnalysis, ExpandedRuleSet } from '../core/types';
import { allProviders, fileKey, isTag, relativeFile, sameFile } from './providerPaths';
import { validPort } from './rulesInputs';

export type RuleField =
  | 'domain_suffix'
  | 'domain'
  | 'domain_keyword'
  | 'domain_regex'
  | 'ip_cidr'
  | 'port'
  | 'package_name'
  | 'process_name';

export const ALL_FIELDS: RuleField[] = [
  'domain_suffix',
  'domain',
  'domain_keyword',
  'domain_regex',
  'ip_cidr',
  'port',
  'package_name',
  'process_name'
];

const DOMAIN_FIELDS: RuleField[] = ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex'];
const ISOLATED_FIELDS: RuleField[] = ['ip_cidr', 'port', 'package_name', 'process_name'];

export const FIELD_LABELS: Record<RuleField, string> = {
  domain_suffix: '域名后缀 (domain_suffix)',
  domain: '完整域名 (domain)',
  domain_keyword: '关键词 (domain_keyword)',
  domain_regex: '域名正则 (domain_regex)',
  ip_cidr: 'IP CIDR (ip_cidr)',
  port: '端口 (port)',
  package_name: 'Android 包名 (package_name)',
  process_name: '进程名 (process_name)'
};

function isSimpleEditableHeadlessRule(r: any): boolean {
  if (!r || typeof r !== 'object' || r.type || r.invert) return false;
  const keys = Object.keys(r);
  if (!keys.length || keys.some(key => {
    const values = Array.isArray(r[key]) ? r[key] : [r[key]];
    return !values.length || values.some((v: unknown) => key === 'port'
      ? typeof v !== 'number' || !validPort(String(v))
      : typeof v !== 'string' || !v.trim());
  })) return false;
  if (!keys.every((k) => (ALL_FIELDS as string[]).includes(k))) return false;
  const hasDom = keys.some((k) => (DOMAIN_FIELDS as string[]).includes(k));
  const isoKeys = keys.filter((k) => (ISOLATED_FIELDS as string[]).includes(k));
  if (hasDom && isoKeys.length === 0) return true;
  if (!hasDom && isoKeys.length === 1) return true;
  return false;
}

export function readRules(currentDoc: any) {
  const merged: Record<RuleField, string[]> = {
    domain_suffix: [],
    domain: [],
    domain_keyword: [],
    domain_regex: [],
    ip_cidr: [],
    port: [],
    package_name: [],
    process_name: []
  };
  const passthrough: any[] = [];
  const rules = Array.isArray(currentDoc.rules) ? currentDoc.rules : [];
  for (const r of rules) {
    if (!isSimpleEditableHeadlessRule(r)) {
      passthrough.push(r);
      continue;
    }
    for (const k of ALL_FIELDS) {
      const v = r?.[k];
      if (typeof v === 'string' || typeof v === 'number') {
        merged[k].push(String(v));
      } else if (Array.isArray(v)) {
        merged[k].push(...v.filter((x: any) => typeof x === 'string' || typeof x === 'number').map(String));
      }
    }
  }
  return { editableMap: merged, passthroughRules: passthrough };
}

export function localSources(analysis: ConfigAnalysis) {
  const all = analysis.expandedRuleSets;
  const providers = allProviders(analysis);
  return all.filter(rs => {
    const key = fileKey(rs.path);
    return rs.type === 'local' && rs.format === 'source' && isTag(rs.tag) && /\.jsonc?$/.test(key)
      && !/^(?:config|sing-box|singbox)\.jsonc?$/.test(key)
      && !all.some(r => r !== rs && (r.tag === rs.tag || sameFile(r.path, key)))
      && !providers.some(p => sameFile(p?.path, key));
  });
}

type Doc = { rules: any[] };
type Change = (doc: Doc) => Doc;

export function addRules(input: string, field: RuleField): Change {
  const { count, buckets } = parseClassicalRulesText(input, field);
  const malformed = Array.from(input.matchAll(/^\s*(?:-\s*)?['"]?(?:DST-)?PORT\s*,\s*([^,\s'"]*)/gim))
    .some(m => !validPort(m[1]));
  if (malformed || buckets.port.some(v => !validPort(v))) throw new Error('端口须为 1–65535 的整数，整批未添加');
  if (!count) throw new Error('请输入有效的规则');
  return doc => {
    const { editableMap } = readRules(doc);
    const rules = [...doc.rules];
    for (const k of ALL_FIELDS) {
      const existing = new Set(editableMap[k]);
      const adds = [...new Set(buckets[k])].filter(v => !existing.has(v));
      if (!adds.length) continue;
      const index = rules.findIndex(r => isSimpleEditableHeadlessRule(r) && Object.hasOwn(r, k));
      const old = index < 0 ? {} : rules[index];
      const values = index < 0 ? [] : [old[k]].flat();
      const updated = { ...old, [k]: [...values, ...(k === 'port' ? adds.map(Number) : adds)] };
      if (index < 0) rules.push(updated);
      else rules[index] = updated;
    }
    return { ...doc, rules };
  };
}

export const removeRule = (key: RuleField, value: string): Change => doc => {
  const rules = doc.rules.flatMap(r => {
    if (!isSimpleEditableHeadlessRule(r) || !Object.hasOwn(r, key)) return [r];
    if (![r[key]].flat().some(v => String(v) === value)) return [r];
    const rest = { ...r };
    const kept = [r[key]].flat().filter(v => String(v) !== value);
    if (kept.length) rest[key] = kept;
    else delete rest[key];
    return Object.keys(rest).length ? [rest] : [];
  });
  return { ...doc, rules };
};

export interface RuleFiles {
  localRuleSets: Record<string, any>;
  localRuleSetMeta?: Record<string, CompanionFileStatus>;
  companionsLoading?: boolean;
  workspaceEpoch?: number;
  onSaveLocalRuleSet: (tag: string, nextData: any, relPath?: string) => Promise<void | boolean>;
}

const emptyDoc = { version: 1, rules: [] };

export function useRuleWriter(props: RuleFiles & { analysis: ConfigAnalysis }, rs?: ExpandedRuleSet) {
  const { localRuleSets, localRuleSetMeta, companionsLoading, onSaveLocalRuleSet } = props;
  const tag = rs?.tag ?? '';
  const path = relativeFile(rs?.path);
  const meta = localRuleSetMeta?.[tag];
  const source = localRuleSets[tag];
  // Legacy shells have no metadata. Don't reuse their document after a path change.
  const bindings = useRef(new WeakMap<object, string>());
  useLayoutEffect(() => {
    if (!localRuleSetMeta) for (const item of localSources(props.analysis)) {
      const doc = localRuleSets[item.tag];
      if (doc && typeof doc === 'object' && !bindings.current.has(doc)) bindings.current.set(doc, relativeFile(item.path));
    }
  }, [props.analysis, localRuleSets, localRuleSetMeta]);
  const bound = bindings.current.get(source);
  const reason = companionsLoading ? '伴生文件正在加载'
    : !rs ? '没有可安全编辑的本地 source JSON 规则集，请检查格式、路径及重名冲突'
    : meta?.status === 'read_error' ? '规则集读取失败，请检查文件后重新加载'
    : meta?.status === 'parse_error' ? '规则集解析失败，请修复文件后重新加载'
    : (meta && relativeFile(meta.relPath) !== path) || (!meta && bound && path !== bound) ? '文件路径已改变，请重新加载'
    : (localRuleSetMeta && !meta) || (!Array.isArray(source?.rules) && meta?.status !== 'missing')
      || (meta?.status === 'missing' && source != null) ? '尚未确认文件内容，请重新加载' : '';
  const doc = reason ? emptyDoc : source ?? emptyDoc;
  const [saving, setSaving] = useState(false);
  type Job = { change: Change; done: (ok: boolean) => void; fail: (error: unknown) => void };
  type Queue = { latest: Doc; jobs: Job[]; running: boolean };
  const queue = useRef<Queue | null>(null);
  const [revision, advance] = useReducer((v: number) => v + 1, 0);
  useLayoutEffect(() => {
    setSaving(false);
    if (reason) return;
    const q: Queue = { latest: doc, jobs: [], running: false };
    queue.current = q;
    return () => {
      queue.current = null;
      for (const job of q.jobs) job.done(false);
    };
  }, [tag, path, reason, props.workspaceEpoch]);
  useLayoutEffect(() => {
    const q = queue.current;
    if (q && !q.running && !q.jobs.length) q.latest = doc;
  }, [doc]);

  // Starting the next write on a render boundary lets the shell publish its
  // new metadata and callback. Chaining the old callback reuses stale metadata.
  useEffect(() => {
    const q = queue.current;
    const rel = rs?.path;
    if (!q || q.running || !rel || reason) return;
    const job = q.jobs.shift();
    if (!job) return;
    q.running = true;
    const run = async () => {
      const next = job.change(q.latest);
      if (await onSaveLocalRuleSet(tag, next, rel) === false || queue.current !== q) return false;
      q.latest = next;
      return true;
    };
    void run().then(job.done, job.fail).finally(() => {
      q.running = false;
      if (queue.current !== q) return;
      if (q.jobs.length) advance();
      else setSaving(false);
    });
  }, [revision, tag, rs?.path, reason, onSaveLocalRuleSet]);

  const submit = (change: Change) => new Promise<boolean>((done, fail) => {
    const q = queue.current;
    if (!q || reason || !rs?.path) return done(false);
    q.jobs.push({ change, done, fail });
    setSaving(true);
    advance();
  });
  return { reason, doc, saving, submit };
}
