import { parseJsonc } from './jsonc';
import type { Box4ConfigInfo } from './types';
import { configPaths, requirePrimary } from '../adapters/workspaceConfig';
import { parseBool, parseShellKeyValues } from '../adapters/ksuShell';

const ENTRY_LIMIT = 4 * 1024 * 1024;
const TOTAL_LIMIT = 8 * ENTRY_LIMIT;
export const ZIP_LIMIT = 128 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });

// Same CRC-32 as scripts/zip-utils.mjs, kept browser-only and updated per chunk.
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error('ZIP 目录、文件头或数据损坏，无法完整载入');
}

async function readText(bytes: Uint8Array<ArrayBuffer>, method: number, size: number, crc: number, remaining: number) {
  const limit = Math.min(ENTRY_LIMIT, remaining);
  const overflow = () => new Error('ZIP 解压超限（单文件 4 MiB，累计 32 MiB）');
  if (size > limit) throw overflow();
  const chunks: Uint8Array[] = [];
  let count = 0, sum = 0xffffffff;
  function accept(chunk: Uint8Array) {
    count += chunk.length;
    if (count > limit) throw overflow();
    for (const value of chunk) sum = crcTable[(sum ^ value) & 255] ^ (sum >>> 8);
    chunks.push(chunk);
  }

  if (method === 0) {
    accept(bytes);
  } else {
    if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('不支持该 ZIP 压缩方式');
    // Feed bounded slices as well: a single large compressed write can queue
    // many output chunks before the reader has a chance to cancel.
    let offset = 0;
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (offset >= bytes.length) return controller.close();
        controller.enqueue(bytes.subarray(offset, offset + 4096));
        offset += 4096;
      }
    });
    const reader = stream.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accept(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw new Error('ZIP 解压失败或内容损坏：' + String(error));
    } finally {
      reader.releaseLock();
    }
  }
  check(count === size && ((sum ^ 0xffffffff) >>> 0) === crc);
  const out = new Uint8Array(count);
  let written = 0;
  for (const chunk of chunks) { out.set(chunk, written); written += chunk.length; }
  return decoder.decode(out);
}

const sourceJson = /(?:^|\/)source\/.+\.jsonc?$/i;

// Check even unreferenced files before the loader can publish any part of the archive.
function validateSource(name: string, text: string) {
  const body = text.trimStart().replace(/^#[^\r\n]*(?:\r\n?|\n|$)/, '');
  const { data, errors } = parseJsonc(body);
  if (errors.length || !data || typeof data !== 'object') throw new Error('ZIP 文件解析失败：' + name);
}

function shouldExtract(name: string) {
  if (sourceJson.test(name)) return true;
  if (/(?:^|\/)(dashboard|zashboard|webroot|ui|tailscale)\//i.test(name)) return false;
  return /\.(jsonc?|ya?ml|conf|config|ini)$/i.test(name) ||
    /(?:^|\/)config\.json[a-z0-9._-]*$/i.test(name) ||
    name.includes('.editor-backups/') && name.endsWith('.bak');
}

async function unzip(buf: ArrayBuffer) {
  if (buf.byteLength > ZIP_LIMIT) throw new Error('ZIP 超过 128 MiB');
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const n16 = (at: number) => view.getUint16(at, true);
  const n32 = (at: number) => view.getUint32(at, true);
  let end = buf.byteLength - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (n32(end) !== 0x06054b50 || end + 22 + n16(end + 20) !== buf.byteLength)) end--;
  check(end >= min && !n32(end + 4));
  const count = n16(end + 10);
  const start = n32(end + 16);
  check(count === n16(end + 8) && count <= 8192 && start + n32(end + 12) === end);
  let pos = start;
  const entries = [];
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && n32(pos) === 0x02014b50 && !n16(pos + 34));
    const flags = n16(pos + 8), method = n16(pos + 10), crc = n32(pos + 16);
    const compressed = n32(pos + 20), size = n32(pos + 24), len = n16(pos + 28);
    const local = n32(pos + 42);
    const nameAt = pos + 46;
    pos = nameAt + len + n16(pos + 30) + n16(pos + 32);
    check(pos <= end && len > 0 && !(flags & 1) && local + 30 <= start && n32(local) === 0x04034b50);
    check(flags === n16(local + 6) && method === n16(local + 8) && len === n16(local + 26));
    const dataAt = local + 30 + len + n16(local + 28);
    let after = dataAt + compressed;
    check(after <= start && (method !== 0 || compressed === size));
    const nameBytes = bytes.subarray(nameAt, nameAt + len);
    check(nameBytes.every((v, j) => v === bytes[local + 30 + j]));
    const name = decoder.decode(nameBytes).replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/\.\//g, '/');
    check(!/^(?:\/|[A-Za-z]:)|[\0\r\n]|(?:^|\/)\.\.(?:\/|$)|\/\//.test(name) && !names.has(name));
    names.add(name);
    let info = local + 14;
    if (flags & 8) {
      if (after + 4 <= start && n32(after) === 0x08074b50) after += 4;
      info = after;
      after += 12;
      check(after <= start);
    }
    check(n32(info) === crc && n32(info + 4) === compressed && n32(info + 8) === size);
    entries.push({ name, local, dataAt, compressed, size, crc, method, after });
  }
  check(pos === end);
  entries.sort((a, b) => a.local - b.local);
  const texts: Record<string, string> = Object.create(null);
  let remaining = TOTAL_LIMIT, previousEnd = 0;
  for (const e of entries) {
    check(e.local >= previousEnd);
    previousEnd = e.after;
    if (!shouldExtract(e.name)) continue;
    const data = bytes.subarray(e.dataAt, e.dataAt + e.compressed);
    texts[e.name] = await readText(data, e.method, e.size, e.crc, remaining);
    if (sourceJson.test(e.name)) validateSource(e.name, texts[e.name]);
    remaining -= e.size;
  }
  return texts;
}

export async function extractZipWorkspace(buf: ArrayBuffer) {
  const allTexts = await unzip(buf);
  const keys = Object.keys(allTexts);
  const preferredMain = (items: string[]) => items.find(k => k.endsWith('config.json')) ?? items[0];
  const main = preferredMain(keys.filter(k => /(^|\/)sing-box\/config\.jsonc?$/i.test(k)))
    ?? preferredMain(keys.filter(k => /^config\.jsonc?$/i.test(k)))
    ?? preferredMain(keys.filter(k => /\/config\.jsonc?$/i.test(k) &&
      !/(^|\/)(source|ruleset|configs|confdir|\.editor-[^/]+)\//.test(k)));
  const sbPrefix = main ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const files: Record<string, string> = Object.create(null);
  for (const key of keys) {
    if (key.startsWith(sbPrefix)) files[key.slice(sbPrefix.length)] = allTexts[key];
  }
  const candidates = configPaths(Object.keys(files));
  const { convertExternalConfigToSingBox } = await import('./subConvert');
  // A named main config must be valid. Without one, skip unrelated JSON
  // metadata and look for a recognizable config among the normal candidates.
  let primaryConfig = '';
  for (const candidate of main ? [main.slice(sbPrefix.length)] : candidates) {
    const converted = convertExternalConfigToSingBox(files[candidate], candidate);
    if (converted.kind === 'invalid') continue;
    try {
      requirePrimary(converted.content, candidate);
    } catch (e) {
      if (main) throw e;
      continue;
    }
    files[candidate] = converted.content;
    primaryConfig = candidate;
    break;
  }
  if (!primaryConfig) throw new Error('ZIP 中未找到可用的主配置');
  const configFiles = [primaryConfig, ...candidates.filter(k => k !== primaryConfig)];

  let box4: Box4ConfigInfo | null = null;
  const boxRootPrefix = sbPrefix.endsWith('sing-box/') ? sbPrefix.slice(0, -'sing-box/'.length) : sbPrefix;
  const boxCfgTxt = allTexts[`${boxRootPrefix}scripts/box.config`];
  const tpCfgTxt = allTexts[`${boxRootPrefix}scripts/tproxy.conf`];
  const setIniTxt = allTexts[`${boxRootPrefix}settings.ini`];
  if (boxCfgTxt || tpCfgTxt || setIniTxt) {
    const kv = {
      ...(setIniTxt ? parseShellKeyValues(setIniTxt) : {}),
      ...(boxCfgTxt ? parseShellKeyValues(boxCfgTxt) : {}),
      ...(tpCfgTxt ? parseShellKeyValues(tpCfgTxt) : {})
    };
    const rawMode = kv.PROXY_MODE !== undefined ? Number(kv.PROXY_MODE) : null;
    const method = kv.proxy_method
      ? kv.proxy_method.toUpperCase()
      : rawMode === 2
        ? 'REDIRECT'
        : rawMode === 3
          ? 'CORE'
          : 'TPROXY';
    box4 = {
      variant: setIniTxt && !boxCfgTxt ? 'bfr' : 'box4magisk',
      configFile: tpCfgTxt ? `${boxRootPrefix}scripts/tproxy.conf` : `${boxRootPrefix}scripts/box.config`,
      binName: kv.bin_name || kv.BIN_NAME || 'sing-box',
      proxyMode: kv.APP_PROXY_MODE || kv.proxy_mode || 'blacklist',
      proxyMethod: method,
      rawProxyModeNum: rawMode,
      tproxyPort: Number(kv.tproxy_port || kv.PROXY_TCP_PORT) || null,
      redirPort: Number(kv.redir_port || kv.REDIR_PORT) || null,
      tunDevice: kv.tun_device || 'tun0',
      ipv6: parseBool(kv.PROXY_IPV6 ?? kv.ipv6),
      raw: kv
    };
  }

  return { files, configFiles, primaryConfig, box4 };
}
