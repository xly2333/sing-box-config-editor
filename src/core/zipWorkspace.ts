import type { Box4ConfigInfo } from './types';

function parseShellKVSimple(txt: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('[')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    if (v.startsWith('"') || v.startsWith("'")) {
      const q = v[0];
      let endIdx = -1;
      for (let i = 1; i < v.length; i++) {
        if (v[i] === q && (q === "'" || v[i - 1] !== '\\')) {
          endIdx = i;
          break;
        }
      }
      if (endIdx !== -1) v = v.slice(1, endIdx);
      if (q === '"') v = v.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      const hashIdx = v.indexOf('#');
      if (hashIdx !== -1) v = v.slice(0, hashIdx).trim();
    }
    out[k] = v;
  }
  return out;
}

/**
 * Pure Web API ZIP extractor for phone `box.zip` or config bundles (zero external dependencies).
 */
export async function extractZipWorkspace(buf: ArrayBuffer): Promise<{
  files: Record<string, string>;
  configFiles: string[];
  primaryConfig: string;
  box4: Box4ConfigInfo | null;
}> {
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  const minPos = Math.max(0, u8.length - 65558);
  for (let i = u8.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('无效的 ZIP 压缩包');

  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8', { fatal: false });
  const rawEntries: Array<{ name: string; method: number; compSize: number; uncompSize: number; localOffset: number }> = [];

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= u8.length; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    if (ptr + 46 + nameLen > u8.length) break;
    const name = dec.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/\\/g, '/').replace(/^\/+/, '');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith('/') && !name.split('/').includes('..') && uncompSize <= 4 * 1024 * 1024) {
      rawEntries.push({ name, method, compSize, uncompSize, localOffset });
    }
  }

  const shouldExtract = (n: string) => {
    const low = n.toLowerCase();
    if (low.includes('/dashboard/') || low.includes('/zashboard/') || low.includes('/webroot/') || low.includes('/ui/') || low.includes('/tailscale/')) {
      return false;
    }
    return (
      /\.(json|jsonc|yaml|yml|conf|config|ini)$/i.test(low) ||
      /config\.json[a-z0-9._-]*$/i.test(low) ||
      low.includes('.editor-backups/') && low.endsWith('.bak')
    );
  };

  const readEntryText = async (e: typeof rawEntries[number]): Promise<string | null> => {
    if (e.localOffset + 30 > u8.length || view.getUint32(e.localOffset, true) !== 0x04034b50) return null;
    const nLen = view.getUint16(e.localOffset + 26, true);
    const xLen = view.getUint16(e.localOffset + 28, true);
    const dataStart = e.localOffset + 30 + nLen + xLen;
    if (dataStart + e.compSize > u8.length) return null;
    const slice = u8.subarray(dataStart, dataStart + e.compSize);
    if (e.method === 0) return dec.decode(slice);
    if (e.method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const readPromise = new Response(ds.readable).arrayBuffer();
      await writer.write(slice);
      await writer.close();
      const ab = await readPromise;
      return dec.decode(new Uint8Array(ab));
    }
    return null;
  };

  const allTexts: Record<string, string> = {};
  for (const e of rawEntries) {
    if (!shouldExtract(e.name)) continue;
    const txt = await readEntryText(e).catch(() => null);
    if (txt !== null) allTexts[e.name] = txt;
  }

  // Flexible prefix detection: prefer */sing-box/config.json, then known prefixes, then any */config.json
  const allKeys = Object.keys(allTexts);
  let sbPrefix = '';
  const sbExact = allKeys.find((k) => k === 'sing-box/config.json' || k.endsWith('/sing-box/config.json'));
  if (sbExact) {
    sbPrefix = sbExact.slice(0, -'config.json'.length);
  } else {
    const anyCfg = allKeys.find((k) => k === 'config.json' || k.endsWith('/config.json'));
    if (anyCfg) sbPrefix = anyCfg.slice(0, -'config.json'.length);
  }

  const files: Record<string, string> = {};
  const configFiles: string[] = [];
  for (const [fullKey, content] of Object.entries(allTexts)) {
    if (sbPrefix && fullKey.startsWith(sbPrefix)) {
      const rel = fullKey.slice(sbPrefix.length);
      files[rel] = content;
      if (!rel.includes('/') && !rel.startsWith('.')) {
        configFiles.push(rel);
      }
    } else if (!sbPrefix) {
      files[fullKey] = content;
      if (!fullKey.includes('/') && /\.(json|jsonc|yaml|yml)$/i.test(fullKey)) configFiles.push(fullKey);
    }
  }

  let box4: Box4ConfigInfo | null = null;
  const boxRootPrefix = sbPrefix.endsWith('sing-box/') ? sbPrefix.slice(0, -'sing-box/'.length) : sbPrefix;
  const boxCfgTxt = allTexts[`${boxRootPrefix}scripts/box.config`];
  const tpCfgTxt = allTexts[`${boxRootPrefix}scripts/tproxy.conf`];
  const setIniTxt = allTexts[`${boxRootPrefix}settings.ini`];
  if (boxCfgTxt || tpCfgTxt || setIniTxt) {
    const kv = {
      ...(setIniTxt ? parseShellKVSimple(setIniTxt) : {}),
      ...(boxCfgTxt ? parseShellKVSimple(boxCfgTxt) : {}),
      ...(tpCfgTxt ? parseShellKVSimple(tpCfgTxt) : {})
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
      ipv6: kv.PROXY_IPV6 !== undefined ? kv.PROXY_IPV6 === '1' : kv.ipv6 !== undefined ? kv.ipv6 === 'true' || kv.ipv6 === '1' : null,
      raw: kv
    };
  }

  configFiles.sort((a, b) => (a === 'config.json' ? -1 : b === 'config.json' ? 1 : a.localeCompare(b)));
  const primaryConfig = configFiles[0] || Object.keys(files)[0] || 'config.json';
  return { files, configFiles, primaryConfig, box4 };
}
