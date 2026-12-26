import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accept, edit, mount } from '../../components/__tests__/w2aBrowser.mjs';

const dirty = '{"log":{"level":"debug"}}';
const rule = (file, format = 'source') => JSON.stringify({
  route: { rule_set: [{ tag: 'T', type: 'local', format, path: './' + file }] },
  providers: [{ tag: 'P', type: 'local', path: './custom/p.json' }]
});
const waitCache = p => p.waitForFunction(() => !w.companionsLoading && !w.loading);

test('dropping a provider reuses the parsed companion without I/O and clears it on workspace change', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    files['source/one.json'] = '[{"tag":"one","type":"socks"}]';
    const read = b.readFile;
    window.reads = [];
    b.readFile = async path => { reads.push(path); return read(path); };
  });
  await edit(p, '{"outbound_providers":[{"type":"local","tag":"p","path":"./source/one.json"}]}');
  await p.waitForFunction(() => w.providerFiles.p?.nodes.length === 1);
  const unused = () => p.evaluate(() => w.analysis.issues.some(i => i.id === 'unused-local-provider'));
  assert.equal(await unused(), false);
  await edit(p, '{}');
  await waitCache(p);
  assert.equal(await unused(), true);
  assert.deepEqual(await p.evaluate(() => reads), ['source/one.json']);
  await p.evaluate(() => { void w.handleSwitchWorkDir('D2'); });
  await accept(p);
  await p.waitForFunction(() => w.expectedWorkDir === 'D2' && !w.loading);
  assert.equal(await unused(), false);
});

test('dirty directory switch requires consent, freezes Ctrl+S and binds the next save to its directory', async t => {
  const p = await mount(t);
  await edit(p, dirty);
  const start = () => p.evaluate(() => { window.operation = w.handleSwitchWorkDir('D2'); });
  await start();
  await p.locator('.modal-box .cancel').click();
  assert.deepEqual(await p.evaluate(() => [dir, w.rawConfig, w.isDirty]), ['D1', dirty, true]);
  await p.evaluate(() => {
    const wait = barrier(), original = b.getEnv;
    b.getEnv = () => wait.then(original);
  });
  await start();
  await accept(p);
  await p.waitForFunction(() => w.loading && dir === 'D2');
  await p.keyboard.press('Control+s');
  await p.keyboard.press('Control+z');
  await p.evaluate(() => w.handleSaveConfig());
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, writes.length]), [dirty, 0]);
  await p.evaluate(() => { release(); return operation; });
  await p.waitForFunction(() => !w.loading && w.expectedWorkDir === 'D2');
  await edit(p, dirty);
  await p.keyboard.press('Control+s');
  await p.waitForFunction(() => !w.isDirty);
  assert.equal(await p.evaluate(() => writes[0].opts.expectedWorkDir), 'D2');
});

test('late status and backups cannot unlock another load or change the active draft', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    const old = barrier(), original = b.getEnv, read = b.readFile;
    window.finishOld = release;
    b.getEnv = () => old.then(() => ({ workDir: 'D1', configFiles: ['old.json'] }));
    b.listBackups = () => { window.backupStarted = true; return old.then(() => [{ name: 'old' }]); };
    window.older = Promise.all([w.loadBackups(), w.refreshEnvStatus()]);
    b.getEnv = original;
    b.listBackups = async () => [];
    const wait = barrier();
    b.readFile = async f => { await wait; return read(f); };
    window.switching = w.handleSwitchConfigFile('B.json');
  });
  await p.waitForFunction(() => w.loading && window.backupStarted);
  await p.evaluate(() => { finishOld(); return older; });
  assert.deepEqual(await p.evaluate(() => [w.loading, w.activeConfigFile, w.backups]), [true, 'config.json', []]);
  await p.evaluate(() => { release(); return switching; });
  await p.waitForFunction(() => w.activeConfigFile === 'B.json');
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.configFiles]), ['{"route":{}}', ['config.json', 'B.json']]);
  await p.evaluate(() => {
    const wait = barrier(), orig = b.getEnv;
    b.getEnv = () => wait.then(() => ({ workDir: 'D1', configFiles: ['late.json'] }));
    window.late = w.refreshEnvStatus();
    b.getEnv = orig;
  });
  await edit(p, dirty);
  await p.evaluate(() => { release(); return late; });
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.configFiles.includes('late.json')]), [dirty, false]);
});

test('failed file or directory reads retain the previous draft and roll back directory changes', async t => {
  const p = await mount(t);
  await edit(p, dirty);
  await p.evaluate(() => { b.readFile = async () => { throw new Error('unreadable'); }; });
  for (const op of ['file', 'dir']) {
    await p.evaluate(op => { window.done = op === 'file' ? w.handleSwitchConfigFile('B.json') : w.handleSwitchWorkDir('D2'); }, op);
    await accept(p);
    await p.evaluate(() => done);
    await p.waitForFunction(() => !w.loading && w.toast?.ok === false);
    assert.deepEqual(await p.evaluate(() => [w.activeConfigFile, dir, w.rawConfig, w.isDirty]), ['config.json', 'D1', dirty, true]);
  }
});

test('save snapshots stay on the initiating file and edits during save stay dirty', async t => {
  const p = await mount(t);
  await edit(p, dirty);
  await p.evaluate(() => {
    const old = b.writeFile, wait = barrier();
    b.writeFile = (...args) => wait.then(() => old(...args));
    window.save = w.handleSaveConfig();
    void w.handleSwitchConfigFile('B.json');
  });
  await p.waitForFunction(() => w.saving);
  await edit(p, '{}');
  await p.evaluate(() => { release(); return save; });
  await p.waitForFunction(() => !w.saving);
  assert.deepEqual(await p.evaluate(() => [w.activeConfigFile, w.savedConfig, w.rawConfig, w.isDirty]), ['config.json', dirty, '{}', true]);
  await p.evaluate(() => { void w.handleSaveAsNewConfig(); });
  await p.locator('.modal-box input').fill('B.json');
  await p.locator('.modal-box input').press('Enter');
  await p.locator('.modal-box .btn-danger-solid').waitFor();
  await p.keyboard.press('Escape');
  assert.equal(await p.evaluate(() => writes.length), 1);
});

test('root validation, skipped checks and revision invalidation', async t => {
  const p = await mount(t);
  for (const text of ['[]', 'false', 'null', '{']) {
    await edit(p, text);
    await p.evaluate(() => w.handleSaveConfig());
  }
  assert.equal(await p.evaluate(() => writes.length), 0);
  await edit(p, dirty);
  await p.evaluate(() => w.handleRunCheck());
  await p.waitForFunction(() => w.checkResult?.skipped);
  await edit(p, '{}');
  assert.equal(await p.evaluate(() => w.checkResult), null);
  await p.evaluate(() => {
    const wait = barrier();
    b.checkConfig = () => wait.then(() => ({ ok: true }));
    window.done = w.handleRunCheck();
  });
  await edit(p, dirty);
  await p.evaluate(() => { release(); return done; });
  assert.deepEqual(await p.evaluate(() => [w.checking, w.checkResult]), [false, null]);
});

test('stale import, custom backup and subscription callbacks are discarded after a switch', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    const wait = barrier(), old = w;
    b.readBackup = () => { window.restoring = true; return wait.then(() => '{"dns":{}}'); };
    window.restore = w.handleRestoreBackup('custom_dir_T.json.20261225-101010.bak');
    window.lateSub = wait.then(() => old.updateConfig('{"outbounds":[]}'));
  });
  await accept(p);
  await p.waitForFunction(() => window.restoring);
  await p.evaluate(() => {
    window.file = w.handleUniversalImport({ name: 'old.json', text: async () => {
      window.reading = true;
      await new Promise(resolve => { window.finish = resolve; });
      return '{"dns":{}}';
    } });
  });
  await p.waitForFunction(() => window.reading);
  await p.evaluate(() => w.handleSwitchConfigFile('B.json'));
  await p.waitForFunction(() => w.activeConfigFile === 'B.json');
  await p.evaluate(() => { release(); finish(); return Promise.all([restore, lateSub, file]); });
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.isDirty]), ['{"route":{}}', false]);
});

test('offline ZIP import failure retains files, history and draft', async t => {
  const p = await mount(t);
  await edit(p, dirty);
  await p.evaluate(() => {
    const bytes = new Uint8Array(22);
    bytes.set([80,75,5,6]);
    b.importWorkspaceBundle = () => { window.mutated = true; };
    window.done = w.handleUniversalImport(new File([bytes], 'empty.zip'));
  });
  await accept(p);
  await p.evaluate(() => done);
  await p.waitForFunction(() => w.toast?.ok === false);
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.undoCount, !!window.mutated]), [dirty, 1, false]);
});

test('loading, read/parse errors, binary, .srs and mismatched paths prevent companion writes', async t => {
  const p = await mount(t);
  const attempt = () => p.evaluate(() => Promise.all([
    w.handleSaveLocalRuleSet('T', { rules: [] }), w.handleSaveLocalProvider('P', [])
  ]));
  await p.evaluate(() => {
    const wait = barrier(), read = b.readFile;
    b.readFile = f => wait.then(() => read(f));
  });
  await edit(p, rule('custom/a.json'));
  assert.ok(await p.evaluate(() => w.companionsLoading));
  assert.deepEqual(await attempt(), [false, false]);
  await p.evaluate(() => release());
  await waitCache(p);
  assert.equal(await p.evaluate(() => w.localRuleSetMeta.T.status), 'read_error');
  assert.deepEqual(await attempt(), [false, false]);
  await p.evaluate(() => { files['custom/p.json'] = '{'; files['custom/b.json'] = '{"rules":['; });
  await edit(p, rule('custom/b.json'));
  await waitCache(p);
  assert.equal(await p.evaluate(() => w.localRuleSetMeta.T.status), 'parse_error');
  assert.deepEqual(await attempt(), [false, false]);
  await p.evaluate(() => { files['custom/a.srs'] = '{"rules":[]}'; });
  for (const format of ['binary', 'source']) {
    await edit(p, rule('custom/a.srs', format));
    await waitCache(p);
    assert.deepEqual(await attempt(), [false, false]);
  }
  assert.equal(await p.evaluate(() => writes.length), 0);
});

test('serial writes reject stale full snapshots and retain provider headers and sibling fields', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    files['custom/a.json'] = '{"rules":[]}';
    files['custom/p.json'] = '# upload=12\n{"extra":1,"outbounds":[]}';
  });
  await edit(p, rule('custom/a.json'));
  await waitCache(p);
  const results = await p.evaluate(async () => {
    const wrong = await w.handleSaveLocalRuleSet('T', { rules: [] }, 'custom/b.json');
    const a = w.handleSaveLocalRuleSet('T', { rules: [{ port: 11 }] });
    const b = w.handleSaveLocalRuleSet('T', { rules: [{ port: 12 }] });
    const c = w.handleSaveLocalProvider('P', [{ tag: 'ok', type: 'direct' }], 'custom/p.json', w.providerFiles.P);
    return Promise.all([wrong, a, b, c]);
  });
  assert.deepEqual(results, [false, true, false, true]);
  assert.deepEqual(await p.evaluate(() => [writes.length, writes.every(x => x.opts.expectedWorkDir === 'D1'),
    files['custom/p.json'].startsWith('# upload=12'), files['custom/p.json'].includes('"extra":1')]), [2, true, true, true]);
});

test('activation uses the exact ID, warns on dirty draft and forces skip only after a second consent', async t => {
  const p = await mount(t);
  await edit(p, dirty);
  const start = async () => {
    await p.locator('.sub-card button').first().click();
    assert.match(await p.locator('[role=dialog]').innerText(), /未保存草稿/);
    await accept(p);
    await p.locator('[role=dialog]', { hasText: '当前内核不可用' }).waitFor();
  };
  await start();
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !w.saving);
  assert.deepEqual(await p.evaluate(() => [calls.length, w.rawConfig, w.isDirty]), [1, dirty, true]);
  await start();
  await accept(p);
  await p.waitForFunction(() => !w.isDirty);
  assert.deepEqual(await p.evaluate(() => calls.map(c => [c.name, c.target, c.opts.expectedWorkDir, !!c.opts.forceSkipCheck])),
    [false, false, true].map(force => ['daily.json', 'config.json', 'D1', force]));
  assert.equal(await p.evaluate(() => w.rawConfig), '{"dns":{}}');
});

test('HTTP mutation bodies carry the original non-ASCII directory and subscription file identity', async t => {
  const p = await mount(t);
  const rows = await p.evaluate(async () => {
    const rows = [];
    window.fetch = async (path, init) => {
      rows.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    };
    const scoped = http('D:/工作区');
    await scoped.writeFile('A.json', '{}');
    await scoped.controlService('status', 'A.json');
    await scoped.saveProfile('sample', '{}');
    await scoped.renameProfile('sample', 'new');
    await scoped.deleteProfile('new');
    await scoped.activateProfile('sample', 'A.json');
    await scoped.updateBox4Settings({ PROXY_MODE: 3 });
    await scoped.fetchSubscription({});
    return rows;
  });
  assert.equal(rows.length, 8);
  assert.ok(rows.every(row => row.expectedWorkDir === 'D:/工作区'));
  assert.equal(rows.at(-1).configFile, 'A.json');
});

test('an edit and switch in one React batch cannot produce a mismatched document', async t => {
  const p = await mount(t);
  await p.evaluate(next => { w.updateConfig(next); void w.handleSwitchConfigFile('B.json'); }, dirty);
  await p.waitForFunction(() => w.isDirty && !w.loading);
  assert.deepEqual(await p.evaluate(() => [w.activeConfigFile, w.rawConfig]), ['config.json', dirty]);
});

test('a changed backend directory pauses writes until explicit reload and discard consent', async t => {
  const p = await mount(t);
  await edit(p, dirty);
  await p.evaluate(() => {
    window.dir = 'D2';
    files['config.json'] = '{"dns":{}}';
    return w.refreshEnvStatus();
  });
  await p.waitForFunction(() => w.failure);
  await p.keyboard.press('Control+s');
  await p.evaluate(() => { void w.retryLoad(); });
  await p.locator('.modal-box .cancel').click();
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.expectedWorkDir, writes.length]), [dirty, 'D1', 0]);
  await p.evaluate(() => { void w.retryLoad(); });
  await accept(p);
  await p.waitForFunction(() => !w.loading && !w.failure);
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.expectedWorkDir]), ['{"dns":{}}', 'D2']);
});

test('old companion reads cannot leak into a new binding, and backups refresh on save', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    const wait = barrier(), read = b.readFile;
    files['other/current.json'] = '{"rules":[{"port":2}]}';
    b.readFile = f => {
      if (f !== 'other/old.json') return read(f);
      window.pendingRead = true;
      return wait.then(() => ({ content: '{"rules":[{"port":1}]}' }));
    };
    b.listBackups = async () => writes.length ? [{ name: 'config.json.20261225-123400.111-11.bak' }] : [];
  });
  await edit(p, rule('other/old.json'));
  await p.waitForFunction(() => window.pendingRead);
  await edit(p, rule('other/current.json'));
  await waitCache(p);
  await p.evaluate(() => { release(); return w.handleSaveConfig(); });
  await p.waitForFunction(() => w.backups.length === 1);
  assert.deepEqual(await p.evaluate(() => [w.localRuleSets.T.rules[0].port, w.isMainBackup(w.backups[0].name)]), [2, true]);
});

test('HTTP 409/422/500, null and malformed errors keep W1 result shapes on both directory encodings', async t => {
  const p = await mount(t);
  for (const dir of ['D:/work', 'D:/工作区']) {
    const results = await p.evaluate(async dir => {
      const scoped = http(dir);
      const respond = (status, obj) => { window.fetch = async () => Response.json(obj, { status }); };
      respond(409, { ok:false, skipped:true, needsConfirm:true, error:'no core' });
      const confirm = await scoped.activateProfile('daily');
      respond(422, { ok:true, check:{ok:false, output:'invalid'}, error:'check failed' });
      const write = await scoped.writeFile('A.json', '{}');
      respond(422, { ok:false, rel:'a', nodeCount:1, errors:['bad'], error:'partial' });
      const sub = await scoped.fetchSubscription({});
      respond(409, { ok:false, error:'workDir mismatch' });
      const conflict = await scoped.activateProfile('daily').catch(() => null);
      respond(500, { error:'service error' });
      const status = await scoped.controlService('status').catch(e => e.status);
      respond(200, null);
      const empty = await scoped.activateProfile('daily').catch(() => null);
      respond(409, { ok:false, skipped:true, error:'no core' });
      const skipped = await scoped.activateProfile('daily');
      return [confirm.needsConfirm, write.ok, write.check.output, sub.nodeCount, sub.errors[0],
        conflict?.error, status, empty?.ok, skipped.skipped];
    }, dir);
    assert.deepEqual(results, [true, false, 'invalid', 1, 'bad', 'workDir mismatch', 500, false, true]);
  }
});
