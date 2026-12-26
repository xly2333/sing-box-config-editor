// Run with node --test scripts/verify-browser-regression.mjs after both builds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { measureDeslop } from './verify-browser-deslop.mjs';
import { checkSavedBytes, checkSkipped } from './verify-browser-safety.mjs';
import { SAMPLE_CONFIG, VERSION, checkIdentity, waitForServer, withPage, withServer, withVerification } from './verify-browser-sandbox.mjs';
import { positive, sampleCount, validateSample } from './verify-perf-guards.mjs';

test('D-P1-24: reject missing, zero and non-finite metrics before aggregation', () => {
  const sample = { http: true, workDir: 'fixture', topology: 'mixed:7080 HongKong-Auto', entries: 1, lcp: 90, fcp: 40, content: 50 };
  const check = changes => validateSample({ ...sample, ...changes }, 'test', sample);
  check({});
  for (const key of ['lcp', 'fcp', 'content', 'entries']) {
    for (const bad of [0, -1, NaN, Infinity, undefined, null, '10']) {
      assert.throws(() => check({ [key]: bad }), /invalid|missing/);
    }
  }
  for (const bad of [{ http: false }, { workDir: 'other' }, { topology: '' }]) {
    assert.throws(() => check(bad), /wrong backend/);
  }
});

test('D-P1-24: invalid run count and budgets cannot disable comparisons', () => {
  const original = process.env.PERF_RUNS;
  try {
    for (const bad of ['', '0', '-1', 'NaN', 'Infinity']) {
      process.env.PERF_RUNS = bad;
      assert.throws(() => positive('PERF_RUNS', 2500), /positive/);
    }
    for (const bad of ['1.5', '9007199254740992']) {
      process.env.PERF_RUNS = bad;
      assert.throws(sampleCount, /integer/);
    }
    delete process.env.PERF_RUNS;
    assert.equal(sampleCount(), 3);
  } finally {
    if (original === undefined) delete process.env.PERF_RUNS;
    else process.env.PERF_RUNS = original;
  }
});

test('D-P1-25: verify every field even for a successful HTTP response', async t => {
  const target = { workDir: 'fixture', backend: 'node-portable', baseUrl: 'http://127.0.0.1' };
  const valid = { ...target, adapter: 'http', version: VERSION };
  checkIdentity(valid, target);
  for (const field of ['workDir', 'backend', 'adapter', 'version']) {
    for (const bad of [null, '', undefined, 'other']) {
      assert.throws(() => checkIdentity({ ...valid, [field]: bad }, target), /identity/);
    }
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...valid, workDir: 'other' }));
  await assert.rejects(waitForServer(target, () => {}), /identity/);
});

test('D-P1-22: only this save and its exact original bytes count', () => withVerification(async (_, box) => {
  const main = path.join(box.workDir, 'config.json');
  const dir = path.join(box.workDir, '.editor-backups');
  const before = fs.readFileSync(main);
  const draft = '// changed\n' + SAMPLE_CONFIG;
  const name = 'config.json.20260101-100001.bak';
  const previous = new Set(['source_proxy.json.old.bak', 'config.json.old.bak']);
  fs.mkdirSync(dir);
  for (const item of previous) fs.writeFileSync(path.join(dir, item), before);
  const check = () => checkSavedBytes(box.workDir, before, draft, previous, name);
  assert.throws(check, /did not change/);
  fs.writeFileSync(main, draft);
  assert.throws(check, /one new/);
  fs.writeFileSync(path.join(dir, name), draft);
  assert.throws(check, /Wrong pre-save/);
  fs.writeFileSync(path.join(dir, name), before);
  check();
}));

test('C-P1-06: distinguish skipped precheck from conflicts and malformed errors', () => {
  const body = { ok: false, skipped: true, needsConfirm: true, check: { skipped: true }, rel: 'config.json', error: 'missing core' };
  checkSkipped(409, body);
  for (const status of [200, 422, 500]) assert.throws(() => checkSkipped(status, body));
  for (const field of Object.keys(body)) assert.throws(() => checkSkipped(409, { ...body, [field]: undefined }));
  for (const bad of [null, {}, { ...body, ok: true }, { ...body, error: ' ' }]) assert.throws(() => checkSkipped(409, bad));
});

test('WCAG: detect alpha blending on the second primary, card body and gutter', () =>
  withVerification(browser => withPage(browser, { width: 390, height: 844 }, async page => {
    await page.setContent('<div class="card" style="background:white;color:black">' +
      '<button class="btn-primary" style="background:black;color:white">A</button>' +
      '<button class="btn-primary" style="background:transparent">B</button>' +
      '<p>content</p><div class="code-gutter">1</div></div>');
    const low = async () => (await measureDeslop(page)).filter(v => v.kind === 'deslop-contrast');
    assert.equal((await low()).length, 0);
    await page.addStyleTag({ content: 'button + button, p, .code-gutter { color:rgba(0,0,0,.1) }' });
    const violations = await low();
    assert.equal(violations.length, 3);
    for (const kind of ['primary', 'card', 'gutter']) assert.ok(violations.some(v => v.detail.includes(' ' + kind + ' ')));
  })));

test('D-P1-26: partial initialization rolls back its root', async t => {
  const mkdir = fs.mkdirSync;
  let root;
  t.mock.method(fs, 'mkdirSync', (dir, ...args) => {
    if (dir.endsWith(path.join('box', 'scripts'))) {
      root = path.dirname(path.dirname(dir));
      throw new Error('partial fixture');
    }
    return mkdir(dir, ...args);
  });
  await assert.rejects(withVerification(() => assert.fail('unexpected launch')), /partial fixture/);
  assert.ok(root && !fs.existsSync(root));
});

test('D-P1-25/26: concurrent Node and Go instances, failed context and browser close', async t => {
  const launch = chromium.launchServer.bind(chromium);
  let edge, root;
  const urls = [];
  t.mock.method(chromium, 'launchServer', async opts => {
    const server = await launch(opts);
    edge = server.process();
    return server;
  });
  await assert.rejects(withVerification(async (browser, box) => {
    root = path.dirname(box.workDir);
    await withServer(box, 'node-portable', node => withServer(box, 'sb-edit-go', async go => {
      assert.notEqual(node.baseUrl, go.baseUrl);
      for (const target of [node, go]) {
        urls.push(target.baseUrl);
        const response = await fetch(target.baseUrl + '/api/env');
        checkIdentity(await response.json(), target);
        await assert.rejects(withPage(browser, { width: 390, height: 844 }, async (page, ctx) => {
          await page.goto(target.baseUrl);
          ctx.close = async () => { throw new Error('context close rejected'); };
        }), /context close rejected/);
      }
    }));
    browser.close = async () => { throw new Error('browser close rejected'); };
  }), /browser close rejected/);
  assert.ok(edge.exitCode !== null || edge.signalCode !== null);
  assert.ok(!fs.existsSync(root));
  for (const url of urls) await assert.rejects(fetch(url + '/api/env', { signal: AbortSignal.timeout(1500) }), /fetch failed/);
});

for (const backend of ['node-portable', 'sb-edit-go']) {
  test(backend + ': save, backup, skipped activation and explicit retry', () =>
    withVerification((_, box) => withServer(box, backend, async ({ baseUrl, workDir }) => {
      const post = async (endpoint, body, status) => {
        const response = await fetch(baseUrl + '/api/' + endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ ...body, expectedWorkDir: workDir }), signal: AbortSignal.timeout(8000)
        });
        assert.equal(response.status, status, backend + ' ' + endpoint);
        return response.json();
      };
      const draft = '// regression\n' + SAMPLE_CONFIG;
      const write = await post('fs/write', {
        rel: 'config.json', content: draft, backup: true, checkBeforeWrite: true
      }, 200);
      assert.equal(write.ok, true);
      checkSavedBytes(workDir, Buffer.from(SAMPLE_CONFIG), draft, new Set(), write.backupName);

      const name = 'regression';
      const saved = await post('profiles/save', { name, content: SAMPLE_CONFIG }, 200);
      assert.equal(saved.ok, true);
      const args = { name, targetConfig: 'config.json' };
      const content = () => fs.readFileSync(path.join(workDir, 'config.json'), 'utf8');
      checkSkipped(409, await post('profiles/activate', args, 409));
      assert.ok(content() === draft, 'Skipped check changed disk');
      const applied = await post('profiles/activate', { ...args, forceSkipCheck: true }, 200);
      assert.ok(applied.ok === true && applied.content === SAMPLE_CONFIG && applied.check?.skipped === true);
      assert.ok(content() === SAMPLE_CONFIG);
      assert.equal((await post('profiles/delete', { name }, 200)).ok, true);
    })));
}
