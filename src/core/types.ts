export type AdapterKind = 'ksu' | 'http' | 'offline';

export const DNS_STRATEGIES = ['', 'prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only'] as const;

export type ServiceAction = 'start' | 'stop' | 'restart' | 'status' | 'recover';

export interface Box4ConfigInfo {
  variant: 'box4magisk' | 'bfr' | 'unknown';
  configFile: string;
  binName: string;
  proxyMode: string;
  proxyMethod: string;
  rawProxyModeNum?: number | null;
  tproxyPort: number | null;
  redirPort: number | null;
  tunDevice: string;
  ipv6: boolean | null;
  raw: Record<string, string>;
}

export interface EnvInfo {
  adapter: AdapterKind;
  platform: string;
  workDir: string;
  activeConfig?: string;
  configFiles?: string[];
  binPath: string | null;
  coreVersion: string | null;
  running: boolean;
  hasStartVbs?: boolean;
  hasStopVbs?: boolean;
  box4: Box4ConfigInfo | null;
}

export interface FileReadResult {
  content: string;
  bytes: number;
  mtime: number;
  workDir?: string;
}

export interface DirEntry {
  name: string;
  type: 'file' | 'directory';
  bytes: number;
  mtime: number;
}

export interface CheckResult {
  ok: boolean;
  skipped?: boolean;
  output: string;
}

export interface WriteResult {
  ok: boolean;
  rel: string;
  backupName?: string | null;
  check?: CheckResult | null;
  error?: string;
}

export interface BackupEntry {
  name: string;
  bytes: number;
  mtime: number;
}

export interface ServiceResult {
  ok: boolean;
  running?: boolean;
  message: string;
}

export interface LogResult {
  file: string | null;
  available: string[];
  content: string;
}

export interface ProfileEntry {
  name: string;
  bytes: number;
  mtime: number;
}

export interface SubFetchResult {
  ok: boolean;
  format?: string;
  nodeCount?: number;
  meta?: SubscriptionMeta | null;
  savedPath?: string;
  content?: string;
  error?: string;
}

export interface Box4ExtraInfo {
  available: boolean;
  tproxyConf?: string;
  hasTailscaleCgnatIssue?: boolean;
  bypassIpv4?: string;
  blockQuic?: boolean;
  perfMode?: boolean;
  proxyMode?: number;
  proxyIpv6?: number;
  appProxyEnable?: boolean;
  appProxyMode?: string;
  bypassAppsList?: string;
  proxyAppsList?: string;
}

export interface WriteOptions {
  backup?: boolean;
  checkBeforeWrite?: boolean;
  expectedWorkDir?: string;
}

export interface ActivateOptions {
  forceSkipCheck?: boolean;
  expectedWorkDir?: string;
}

export interface ActivateResult {
  ok: boolean;
  name?: string;
  content?: string;
  check?: CheckResult;
  skipped?: boolean;
  needsConfirm?: boolean;
  error?: string;
}

export interface SubscriptionOptions {
  url: string;
  savePath?: string;
  tag?: string;
  proxyUrl?: string;
  expectedWorkDir?: string;
}

export interface PlatformBridge {
  kind: AdapterKind;
  getEnv(): Promise<EnvInfo>;
  setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }>;
  listDir(rel?: string): Promise<DirEntry[]>;
  listConfigFiles?(): Promise<string[]>;
  readFile(rel: string): Promise<FileReadResult>;
  writeFile(rel: string, content: string, opts?: WriteOptions): Promise<WriteResult>;
  checkConfig(content: string): Promise<CheckResult>;
  listBackups(): Promise<BackupEntry[]>;
  readBackup(name: string): Promise<string>;
  controlService(action: ServiceAction, configFile?: string): Promise<ServiceResult>;
  readLogs(rel?: string, tail?: number): Promise<LogResult>;
  fetchSubscription?(opts: SubscriptionOptions): Promise<SubFetchResult>;
  listProfiles?(): Promise<ProfileEntry[]>;
  saveProfile?(name: string, content: string, options?: { createOnly?: boolean }): Promise<{ ok: boolean; name: string }>;
  activateProfile?(name: string, targetConfig?: string, opts?: ActivateOptions): Promise<ActivateResult>;
  deleteProfile?(name: string): Promise<{ ok: boolean }>;
  renameProfile?(from: string, to: string): Promise<{ ok: boolean; name: string }>;
  getBox4Extra?(): Promise<Box4ExtraInfo>;
  fixBox4Cgnat?(): Promise<{ ok: boolean; message?: string; error?: string }>;
  updateBox4Settings?(patch: Record<string, string | number | boolean>): Promise<{ ok: boolean; message?: string; error?: string }>;
  importWorkspaceBundle?(files: Record<string, string>, box4?: Box4ConfigInfo | null, primaryConfig?: string): void;
  toast?(msg: string): void;
}

export type LintSeverity = 'error' | 'warning' | 'info';

export type LintFixAction =
  | 'allow-magicdns'
  | 'remove-shadow-route'
  | 'enable-anticheat'
  | 'sync-box4-inbound'
  | 'fix-fakeip-order'
  | 'hoist-ads-reject'
  | 'add-urltest-exclude'
  | 'lock-api-loopback'
  | 'prefer-alidns-cn'
  | 'modernize-114'
  | 'set-box4-core-mode'
  | 'fix-dns-proxy-front'
  | 'remove-dead-route-options'
  | 'add-ebpf-cnip-bypass'
  | 'hoist-direct-before-ads';

export interface LintIssue {
  id: string;
  severity: LintSeverity;
  category: 'syntax' | 'reference' | 'shadow' | 'anticheat' | 'box4' | 'deprecation' | 'ipv6' | 'security' | 'routing' | 'dns';
  title: string;
  detail: string;
  fixable?: LintFixAction;
}

export interface ExpandedRuleSet {
  tag: string;
  type: string;
  format?: string;
  url?: string;
  path?: string;
  http_client?: string;
  download_detour?: string;
  update_interval?: string;
  rulesCount?: number;
  sourceIndex: number;
  isBatch: boolean;
}

export interface SubscriptionMeta {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface ProviderNode {
  tag: string;
  type: string;
  server?: string;
  server_port?: number;
  raw: Record<string, unknown>;
}

export interface CompanionFileStatus {
  relPath: string;
  status: 'ok' | 'missing' | 'read_error' | 'parse_error';
  error?: string;
}

export interface ParsedProviderFile {
  raw?: string;
  relPath?: string;
  loadError?: string;
  notFound?: boolean;
  meta: SubscriptionMeta | null;
  nodes: ProviderNode[];
  parseError?: string;
}

export interface ProviderFileMeta {
  relPath: string;
  hasProxyNodes: boolean;
}

export interface AnalyzeOptions {
  lang?: 'zh' | 'en';
  companionFiles?: readonly (ProviderFileMeta | ParsedProviderFile)[];
}

export interface TraceStep {
  index: number;
  matched: boolean;
  summary: string;
  result: string;
}

export interface ConfigAnalysis {
  parsed: Record<string, any> | null;
  syntaxErrors: Array<{ line: number; col: number; offset?: number; message: string }>;
  expandedRuleSets: ExpandedRuleSet[];
  outboundTags: string[];
  inlineNodes: ProviderNode[];
  primaryProxyTag: string | null;
  localProxyUrl: string | null;
  directTags: string[];
  dnsServerTags: string[];
  providerTags: string[];
  providerFieldKey: 'providers' | 'outbound_providers';
  schemaFlavor: 'modern-114' | 'ref1nd-xireiki' | 'legacy-111';
  httpClientTags: string[];
  clashModes: string[];
  ipv6Mode: 'disabled' | 'direct-only' | 'dual-stack' | 'custom';
  antiCheatSafe: boolean;
  dashboards: Array<{ label: string; url: string; kind: 'clash' | 'native' }>;
  issues: LintIssue[];
}
