import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const source = buildSync({
  stdin: { resolveDir: root, loader: 'tsx', contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { FeaturesTab } from './src/components/FeaturesTab';
    import { analyzeConfig } from './src/core/analyzer';
    export { HttpBridge } from './src/adapters/httpBridge';
    export function render(cfg) {
      const rawConfig = JSON.stringify(cfg);
      const noop = () => {};
      return renderToStaticMarkup(<FeaturesTab rawConfig={rawConfig} analysis={analyzeConfig(rawConfig)}
        env={null} activeBox4={null} onRefreshEnv={noop} onUpdateConfig={noop} onNotify={noop} />);
    }
  ` },
  platform: 'node', format: 'cjs', bundle: true, write: false, packages: 'external'
}).outputFiles[0].text;
const mod = { exports: {} };
new Function('module', 'require', source)(mod, createRequire(import.meta.url));
const { render, HttpBridge } = mod.exports;

for (const [name, cfg] of [
  ['invalid inbound', { inbounds: [null, 1] }],
  ['non-array DNS rules', { dns: { rules: {} } }],
  ['object tag', { http_clients: [{ tag: {} }] }],
  ['invalid domain', { route: { rules: [{ domain_suffix: ['mihoyo.com', {}] }] } }]
]) {
  test('audit P0-12 ' + name, () => {
    assert.match(render(cfg), /JSONC 全字段树/);
  });
}

for (const [status, payload, expected] of [
  [200, { ok: true, message: 'done' }, { ok: true, message: 'done' }],
  [200, { ok: false, error: 'not available' }, { ok: false, error: 'not available' }],
  [400, { error: 'invalid field' }, { ok: false, error: 'invalid field' }],
  [409, { error: 'workDir mismatch' }, { ok: false, error: 'workDir mismatch' }],
  [500, null, { ok: false, error: 'HTTP 500' }]
]) {
  test('HTTP bridge ' + status + ' ' + expected.ok, async t => {
    const patch = { PROXY_MODE: 2, expectedWorkDir: '测试目录' };
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(payload, { status }));
    const result = await new HttpBridge().updateBox4Settings(patch);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, '/api/box4/update');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), patch);
    assert.deepEqual(result, expected);
  });
}
