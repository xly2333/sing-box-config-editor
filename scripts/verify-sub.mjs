import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { convertSubBody } from '../server/sub-convert.mjs';
import { REAL_DIR, runCoreCheckInTemp, readZipSingleEntry } from './verify-fixtures.mjs';

// Build a test-only bridge to the real package-private Go converter. The overlay
// lives outside the source tree and never changes the package on disk.
function goSamples(samples) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-verify-sub-'));
  try {
    const overlay = path.join(dir, 'overlay.json');
    const source = path.join(dir, 'samples_test.go');
    const output = path.join(dir, 'results.json');
    fs.writeFileSync(source, `package main

import (
    "encoding/json"
    "os"
    "testing"
)

func TestVerifyConversionSamples(t *testing.T) {
    var samples []string
    if err := json.Unmarshal([]byte(os.Getenv("SBEDIT_SAMPLES")), &samples); err != nil { t.Fatal(err) }
    result := make([]any, len(samples))
    for i, sample := range samples {
        format, nodes := convertSubBody(sample)
        result[i] = map[string]any{"format": format, "obs": nodes}
    }
    data, err := json.Marshal(result)
    if err != nil { t.Fatal(err) }
    if err := os.WriteFile(os.Getenv("SBEDIT_RESULTS"), data, 0600); err != nil { t.Fatal(err) }
}
`);
    const replace = { [path.resolve('cmd/sb-edit/verify_samples_test.go')]: source };
    // A clean checkout has no embedded WebUI. Conversion does not serve assets.
    if (!fs.existsSync('dist/index.html')) {
      const placeholder = path.join(dir, 'index.html');
      fs.writeFileSync(placeholder, '<!doctype html>\n');
      replace[path.resolve('dist/index.html')] = placeholder;
    }
    fs.writeFileSync(overlay, JSON.stringify({ Replace: replace }));
    execFileSync(process.env.GO_BIN || 'go', ['test', '-overlay', overlay, '-count=1',
      '-run', '^TestVerifyConversionSamples$', './cmd/sb-edit'], {
      stdio: 'pipe', timeout: 120000,
      env: { ...process.env, SBEDIT_SAMPLES: JSON.stringify(samples), SBEDIT_RESULTS: output }
    });
    return JSON.parse(fs.readFileSync(output, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

export function runConversionSamples(mod) {
  const uuid = '11111111-2222-3333-4444-555555555555';
  const method = 'aes-256-gcm';
  const password = 'fixture';
  const samples = [
    `proxies:
  - name: ws
    type: vmess
    server: ws.example
    port: 443
    uuid: ${uuid}
    tls: true
    alpn: [h2, http/1.1]
    network: ws
    ws-opts:
      path: /chat
      headers:
        Host: cdn.example`,
    'ss://' + Buffer.from(method + ':' + password).toString('base64') + '@ss.example:8388#SS',
    JSON.stringify({ outbounds: [{ protocol: 'vmess', tag: 'xray',
      settings: { vnext: [{ address: 'xray.example', port: 443, users: [{ id: uuid }] }] },
      streamSettings: { network: 'ws', security: 'tls', tlsSettings: { alpn: ['h2'] }, wsSettings: { path: '/x' } }
    }] }),
    JSON.stringify({ version: 1, servers: [{ remarks: 'sip', server: 'sip.example', server_port: 8389, method, password }] })
  ];
  const vmess = (tag, server, alpn, path, host) => ({
    type: 'vmess', tag, server, server_port: 443, uuid, tls: { enabled: true, alpn },
    transport: { type: 'ws', path, host }
  });
  const ss = (tag, server, server_port) => ({ type: 'shadowsocks', tag, server, server_port, method, password });
  const expected = [
    ['clash-yaml', vmess('ws', 'ws.example', ['h2', 'http/1.1'], '/chat', 'cdn.example')],
    ['share-links', ss('SS', 'ss.example', 8388)],
    ['xray-json', vmess('xray', 'xray.example', ['h2'], '/x')],
    ['sip008-json', ss('sip', 'sip.example', 8389)]
  ];
  const go = goSamples(samples);
  for (const [i, sample] of samples.entries()) {
    const ts = mod.convertAnyInputToNodes(sample);
    const node = convertSubBody(sample);
    for (const [backend, { format, obs }] of Object.entries({ Go: go[i], Node: node, TS: { format: ts.format, obs: ts.outbounds } })) {
      const item = obs?.[0];
      const [wantFormat, want] = expected[i];
      const actual = Object.fromEntries(Object.keys(want).map(key => [key, item?.[key]]));
      if (want.tls) {
        actual.tls = { enabled: item?.tls?.enabled, alpn: item?.tls?.alpn };
        const ws = item?.transport;
        actual.transport = { type: ws?.type, path: ws?.path, host: ws?.headers?.Host };
      }
      if (format !== wantFormat || obs?.length !== 1 || !isDeepStrictEqual(actual, want)) {
        throw new Error(backend + ' conversion mismatch: ' + wantFormat);
      }
    }
  }
  console.log('[3c] Go/Node/TS differential: Clash WS/TLS/ALPN, SS, Xray and SIP008: PASS (4 × 3)');
}

export async function runExternalSuite(mod) {
  // [6] Optional external 3-environment offline verification via env vars (strictly read-only & zero credential logging)
  const desktopDir = REAL_DIR;
  const singBoxExe = desktopDir ? path.join(desktopDir, process.platform === 'win32' ? 'sing-box.exe' : 'sing-box') : '';
  const phoneZip2 = process.env.PHONE_BOX_ZIP || '';
  const phoneZip1 = process.env.LEGACY_BOX_ZIP || '';

  if (!desktopDir && !phoneZip1 && !phoneZip2) {
    console.log('[6a–c] External kernel and archives: SKIP (SINGBOX_DIR, PHONE_BOX_ZIP, LEGACY_BOX_ZIP unset)');
    return;
  }
  if (!fs.existsSync(singBoxExe)) throw new Error('External checks require a kernel in SINGBOX_DIR');
  if (desktopDir) {
    const pcRaw = fs.readFileSync(path.join(desktopDir, 'config.json'), 'utf8');
    const pcCompanions = {};
    if (fs.existsSync(path.join(desktopDir, 'source'))) {
      for (const fn of fs.readdirSync(path.join(desktopDir, 'source'))) {
        if (fn.endsWith('.json')) {
          pcCompanions[`source/${fn}`] = fs.readFileSync(path.join(desktopDir, 'source', fn), 'utf8');
        }
      }
    }
    const pcAna = mod.analyzeConfig(pcRaw, null);
    if (pcAna.syntaxErrors.length > 0 || pcAna.issues.some((i) => i.severity === 'error')) {
      throw new Error('Desktop config analysis reported unexpected errors');
    }
    const pcDisabled = mod.applyIpv6Mode(pcRaw, 'disabled');
    const pcDual = mod.applyIpv6Mode(pcDisabled, 'dual-stack');
    for (const [label, candidate] of [['pc-original', pcRaw], ['pc-ipv4-only', pcDisabled], ['pc-dual-stack', pcDual]]) {
      const chk = runCoreCheckInTemp(singBoxExe, candidate, pcCompanions, text => mod.switchPlatformInbounds(text, 'windows-tun'));
      if (chk.note !== 'native' && chk.ok) console.log('[6a] ' + label + ' checked with Windows TUN substitution');
      if (!chk.ok) throw new Error(`sing-box.exe check failed on ${label}: ${chk.error}`);
    }
    console.log('[6a] Desktop original, IPv4 and dual-stack + sing-box.exe check: PASS');
  }

  if (!phoneZip2) console.log('[6b] Phone archive: SKIP (PHONE_BOX_ZIP unset)');
  else {
    const ab = fs.readFileSync(phoneZip2);
    const bundle = await mod.extractZipWorkspace(ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength));
    const phRaw = bundle.files[bundle.primaryConfig];
    const phAna = mod.analyzeConfig(phRaw, bundle.box4);
    const issueIds = phAna.issues.map((i) => i.fixable).filter(Boolean);
    if (!issueIds.includes('set-box4-core-mode') || !issueIds.includes('fix-fakeip-order')) {
      throw new Error(`Expected phone zip audit issues not detected: ${issueIds.join(',')}`);
    }
    let phFixed = mod.fixFakeipRouteOrder(phRaw);
    phFixed = mod.hoistAdsRejectRule(phFixed);
    phFixed = mod.hoistDirectBeforeAds(phFixed);
    phFixed = mod.preferAlidnsForCn(phFixed);
    phFixed = mod.fixDnsProxyFrontOrder(phFixed);
    phFixed = mod.addUrltestExclude(phFixed);
    phFixed = mod.lockApiToLoopback(phFixed);
    phFixed = mod.switchRuleSetDownloadChannel(phFixed, 'proxy');
    // Validate with Windows TUN inbound substitute for cross-OS sing-box.exe check
    const phForWinCheck = mod.switchPlatformInbounds(phFixed, 'windows-tun');
    const phCompanions = {};
    for (const [k, v] of Object.entries(bundle.files)) {
      if (k.startsWith('source/') && k.endsWith('.json')) phCompanions[k] = v;
    }
    const chkPh = runCoreCheckInTemp(singBoxExe, phForWinCheck, phCompanions, text => mod.switchPlatformInbounds(text, 'windows-tun'));
    if (!chkPh.ok) throw new Error(`sing-box.exe check failed on fixed phone config: ${chkPh.error}`);
    console.log(`[6b] Windows TUN substitution, external phone box.zip extractZipWorkspace (${Object.keys(bundle.files).length} files) + quick-fixes + sing-box.exe check: PASS`);
  }

  if (!phoneZip1) console.log('[6c] Legacy archive: SKIP (LEGACY_BOX_ZIP unset)');
  else {
    for (const entry of ['box/mihomo/config.yaml', 'box/xray/config.json']) {
      const extTxt = readZipSingleEntry(phoneZip1, entry);
      if (!extTxt) throw new Error('Missing legacy ZIP entry: ' + entry);
      const conv = mod.convertExternalConfigToSingBox(extTxt, path.basename(entry));
      if (conv.kind !== 'converted' || (entry.endsWith('.json') && conv.nodeCount === 0)) {
        throw new Error(`Failed converting ${entry}: kind=${conv.kind}`);
      }
      const chkExt = runCoreCheckInTemp(singBoxExe, conv.content, {}, text => mod.switchPlatformInbounds(text, 'windows-tun'));
      if (!chkExt.ok) throw new Error(`sing-box.exe check failed on converted ${entry}: ${chkExt.error}`);
      console.log(`[6c] Real legacy ${entry} -> sing-box (${conv.format}, ${conv.nodeCount} nodes) + sing-box.exe check: PASS`);
    }
  }
}
