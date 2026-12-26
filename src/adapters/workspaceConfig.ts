import { normalizeUtf8Lf, parseJsonc } from '../core/jsonc';

export function isConfigPath(rel: string): boolean {
  if (/[\\:\x00-\x1f]/.test(rel)) return false;
  const parts = rel.split('/');
  if (parts.length > 1 && (parts.length !== 2 || !['configs', 'confdir'].includes(parts[0]))) return false;
  const name = parts[parts.length - 1].toLowerCase();
  if (!name || name.startsWith('.') || name.endsWith('.tmp.json') || name.endsWith('.bak') || name.includes('.bak-')) return false;
  if (['package.json', 'package-lock.json', 'tsconfig.json'].includes(name)) return false;
  return /\.jsonc?$/.test(name) || name.startsWith('config.json');
}

export function configPaths(paths: Iterable<string>): string[] {
  return Array.from(paths).filter(isConfigPath)
    .sort((a, b) => a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b));
}

export function configObject(text: string): Record<string, any> {
  const { data, errors } = parseJsonc(normalizeUtf8Lf(text));
  const e = errors[0];
  if (e) throw new Error(`JSONC 语法错误（${e.line}:${e.col}）${e.message}`);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('配置顶层必须为对象');
  return data;
}

// A ZIP may contain unrelated JSON objects (rule sets, UI metadata, package manifests).
export function requirePrimary(text: string, rel: string) {
  if (!isConfigPath(rel)) throw new Error('ZIP 中没有主配置');
  const obj = configObject(text);
  const arrayFields = ['inbounds', 'outbounds', 'providers', 'outbound_providers', 'http_clients', 'endpoints', 'services'];
  const objectFields = ['log', 'dns', 'ntp', 'certificate', 'route', 'experimental'];
  if (arrayFields.some(k => k in obj && !Array.isArray(obj[k])) ||
      objectFields.some(k => k in obj && (!obj[k] || typeof obj[k] !== 'object' || Array.isArray(obj[k])))) {
    throw new Error('ZIP 主配置字段类型错误');
  }
  if (![...arrayFields, ...objectFields].some(k => Object.hasOwn(obj, k)) &&
      !(Object.keys(obj).length === 0 && /(^|\/)config\.jsonc?$/i.test(rel))) {
    throw new Error('ZIP 中未识别到 sing-box 主配置');
  }
}
