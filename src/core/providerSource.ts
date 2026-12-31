import { normalizeUtf8Lf, parseJsonc } from './jsonc';

export interface ProviderSourceParts {
  header: string;
  body: string;
  data: any;
  list: any;
  array: boolean;
}

export function splitProviderSource(raw: string): ProviderSourceParts {
  const text = normalizeUtf8Lf(raw);
  const header = text.match(/^\s*#[^\n]*\n/)?.[0] ?? '';
  const body = text.slice(header.length);
  const { data } = parseJsonc(body);
  const array = Array.isArray(data);
  const list = array ? data : data?.outbounds;
  return { header, body, data, list, array };
}
