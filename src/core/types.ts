export type AdapterKind = 'ksu' | 'http' | 'offline';

export type ServiceAction = 'start' | 'stop' | 'restart' | 'status' | 'recover';

export interface Box4ConfigInfo {
  variant: 'box4magisk' | 'bfr' | 'unknown';
  configFile: string;
  binName: string;
  proxyMode: string;
  proxyMethod: string;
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
  binPath: string | null;
  coreVersion: string | null;
  running: boolean;
  hasStartVbs?: boolean;
  hasStopVbs?: boolean;
  box4: Box4ConfigInfo | null;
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
}

export interface PlatformBridge {
  kind: AdapterKind;
  getEnv(): Promise<EnvInfo>;
  setWorkDir(workDir: string): Promise<{ ok: boolean; workDir: string }>;
  listDir(rel?: string): Promise<DirEntry[]>;
  readFile(rel: string): Promise<{ content: string; bytes: number; mtime: number }>;
  writeFile(rel: string, content: string, opts?: { backup?: boolean; checkBeforeWrite?: boolean }): Promise<WriteResult>;
  checkConfig(content: string): Promise<CheckResult>;
  listBackups(): Promise<BackupEntry[]>;
  readBackup(name: string): Promise<string>;
  controlService(action: ServiceAction): Promise<ServiceResult>;
  readLogs(rel?: string, tail?: number): Promise<LogResult>;
  fetchSubscription?(opts: { url: string; savePath?: string; tag?: string; proxyUrl?: string }): Promise<SubFetchResult>;
  listProfiles?(): Promise<ProfileEntry[]>;
  saveProfile?(name: string, content: string): Promise<{ ok: boolean; name: string }>;
  activateProfile?(name: string): Promise<{ ok: boolean; name?: string; content?: string; check?: CheckResult; error?: string }>;
  deleteProfile?(name: string): Promise<{ ok: boolean }>;
  renameProfile?(from: string, to: string): Promise<{ ok: boolean; name: string }>;
  getBox4Extra?(): Promise<Box4ExtraInfo>;
  fixBox4Cgnat?(): Promise<{ ok: boolean; message?: string; error?: string }>;
  toast?(msg: string): void;
}

export type LintSeverity = 'error' | 'warning' | 'info';

export interface LintIssue {
  id: string;
  severity: LintSeverity;
  category: 'syntax' | 'reference' | 'shadow' | 'anticheat' | 'box4' | 'deprecation' | 'ipv6';
  title: string;
  detail: string;
  fixable?: 'remove-shadow-route' | 'enable-anticheat' | 'sync-box4-inbound';
}

export interface ExpandedRuleSet {
  tag: string;
  type: string;
  format?: string;
  url?: string;
  path?: string;
  http_client?: string;
  update_interval?: string;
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

export interface ParsedProviderFile {
  meta: SubscriptionMeta | null;
  nodes: ProviderNode[];
  parseError?: string;
}

export interface TraceStep {
  index: number;
  matched: boolean;
  summary: string;
  result: string;
}

export interface ConfigAnalysis {
  parsed: Record<string, any> | null;
  syntaxErrors: Array<{ line: number; col: number; message: string }>;
  expandedRuleSets: ExpandedRuleSet[];
  outboundTags: string[];
  dnsServerTags: string[];
  providerTags: string[];
  httpClientTags: string[];
  clashModes: string[];
  ipv6Mode: 'disabled' | 'direct-only' | 'dual-stack' | 'custom';
  antiCheatSafe: boolean;
  dashboards: Array<{ label: string; url: string; kind: 'clash' | 'native' }>;
  issues: LintIssue[];
}
