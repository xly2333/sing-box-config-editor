import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mount, edit, accept } from '../../components/__tests__/w2aBrowser.mjs';
import { zip } from '../../adapters/__tests__/zipFixture.mjs';

function httpSetup() {
  window.reads = [];
  window.fetch = async (url, init) => {
    if (url === '/api/env') return Response.json({ adapter: 'http', workDir: 'A', configFiles: [
      'source/r.json', 'source\\bad.json', 'package.json', 'config.json', 'B.json'
    ] });
    if (url.startsWith('/api/fs/read?')) {
      const rel = new URL(url, 'http://fixture.invalid').searchParams.get('rel');
      reads.push(rel);
      return window.readResponse?.(rel) ?? Response.json({ workDir: 'A', content: '{}' });
    }
    if (init?.method === 'POST') {
      writes.push(url);
      return Response.json({ code: 'WORKSPACE_MISMATCH', error: 'conflict', skipped: true }, { status: 409 });
    }
    return Response.json({ workDir: 'A', backups: [], profiles: [] });
  };
}

test('AS3B-01/04/07 AS10-01 scoped backup, Box4 and profile reads check both path encodings', async t => {
  const p = await mount(t);
  for (const dir of ['D:/sample', 'D:/工作区']) {
    const result = await p.evaluate(async dir => {
      const scoped = http(dir);
      let refused = 0, verified = 0;
      for (const origin of [undefined, 'elsewhere', dir]) {
        window.fetch = async (url, init) => {
          const u = new URL(url, 'http://fixture.invalid');
          const header = init.headers['X-SB-WorkDir'];
          const expected = header ?? u.searchParams.get('expectedWorkDir');
          if (expected === dir && (!dir.includes('工作区') || !header)) verified++;
          return Response.json({ workDir: origin, backups: [], content: '{}', profiles: [] });
        };
        for (const read of [scoped.listBackups, scoped.readBackup, scoped.getBox4Extra, scoped.listProfiles]) {
          try { await read('one.bak'); }
          catch (e) { if (e.message.includes('读取来源')) refused++; }
        }
      }
      return [refused, verified];
    }, dir);
    assert.deepEqual(result, [8, 12]);
  }
});

test('AS3B-02 initial missing-origin 404 retries the full snapshot once and leaves a locked empty draft', async t => {
  const p = await mount(t, false, 'http', () => {
    window.requests = [];
    window.fetch = async url => {
      requests.push(url);
      return url === '/api/env' ? Response.json({ workDir: 'A', configFiles: ['config.json'] })
        : Response.json({}, { status: 404 });
    };
  });
  assert.deepEqual(await p.evaluate(async () => {
    await w.handleSaveConfig();
    return [requests.filter(u => u === '/api/env').length, requests.filter(u => u.startsWith('/api/fs/read')).length,
      !!w.failure, w.rawConfig, w.undoCount];
  }), [2, 2, true, '', 0]);
});

test('AS3B-02/06 first HTTP read requires proof, filters config names and rejects foreign backup', async t => {
  const p = await mount(t, false, 'http', httpSetup);
  assert.deepEqual(await p.evaluate(() => w.configFiles), ['config.json', 'B.json']);
  await p.evaluate(() => w.handleSwitchConfigFile('source/r.json'));
  await p.evaluate(() => {
    window.readResponse = () => Response.json({ content: '{"wrong":true}' });
    return w.handleSwitchConfigFile('B.json');
  });
  await p.waitForFunction(() => !!w.failure);
  assert.deepEqual(await p.evaluate(() => [reads, w.rawConfig]), [['config.json', 'B.json', 'B.json'], '{}']);
  await p.evaluate(() => {
    let n = 0;
    window.readResponse = () => ++n === 1 ? Response.json({}, { status: 404 }) : Response.json({ workDir: 'A', content: '{}' });
    return w.retryLoad();
  });
  await p.waitForFunction(() => !w.loading && !w.failure);
  assert.equal(await p.evaluate(() => reads.length), 5);
  await p.evaluate(async () => {
    window.fetch = async () => Response.json({ content: '{"wrong":true}', workDir: 'B' });
    await w.handleRestoreBackup('config.json.20260101-000000.bak');
  });
  assert.deepEqual(await p.evaluate(() => [w.rawConfig, w.undoCount]), ['{}', 0]);
});

for (const status of [200, 404]) {
  test('AS3B-02 unverified HTTP companion ' + status + ' retries once then locks', async t => {
    const p = await mount(t, false, 'http', httpSetup);
    await p.evaluate(status => { window.readResponse = () => Response.json({ content: '[]' }, { status }); }, status);
    await edit(p, '{"providers":[{"tag":"P","type":"local","path":"source/p.json"}]}');
    await p.waitForFunction(() => !!w.failure);
    assert.deepEqual(await p.evaluate(async () => {
      await w.handleSaveConfig();
      return [reads.length, writes.length, !!w.providerFiles.P, w.isDirty];
    }), [3, 0, false, true]);
  });
}

for (const action of ['save', 'activate', 'rename', 'box4', 'service', 'subscription', 'directory']) {
  test('AS3B-05 persistent 409 lock on ' + action, async t => {
    const p = await mount(t, false, 'http', httpSetup);
    await edit(p, '{"log":{}}');
    await p.evaluate(action => {
      const run = {
        save: () => w.handleSaveConfig(),
        activate: () => w.handleActivateProfile('one'),
        rename: () => w.bridge.renameProfile('one', 'two'),
        box4: () => w.bridge.updateBox4Settings({ PROXY_MODE: 3 }),
        service: () => w.bridge.controlService('restart'),
        subscription: () => w.bridge.fetchSubscription({}),
        directory: () => w.handleSwitchWorkDir('B')
      };
      window.done = run[action]().catch(() => {});
    }, action);
    if (action === 'directory') await accept(p);
    await p.waitForFunction(() => !!w.failure && !w.saving && !w.loading);
    assert.deepEqual(await p.evaluate(async () => {
      await done;
      await w.handleSaveConfig();
      await w.bridge.writeFile('config.json', '{}').catch(() => {});
      return [w.rawConfig, w.undoCount, writes.length, !!document.querySelector('[role=dialog]')];
    }), ['{"log":{}}', 1, 1, false]);
  });
}

test('AS3B-05 distinguish profile name collision from a message-only directory conflict', async t => {
  const p = await mount(t, false, 'http', httpSetup);
  await p.evaluate(async () => {
    window.fetch = async () => Response.json({ error: 'exists' }, { status: 409 });
    await w.bridge.renameProfile('one', 'two').catch(() => {});
  });
  assert.equal(await p.evaluate(() => w.failure), '');
  await p.evaluate(async () => {
    window.fetch = async () => Response.json({ message: 'WORKSPACE_MISMATCH', needsConfirm: true }, { status: 409 });
    await w.handleActivateProfile('one');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok(await p.evaluate(() => w.failure && !document.querySelector('[role=dialog]')));
});

test('AS3B-03/09 functional updates compose and both history directions block a same-batch switch', async t => {
  const p = await mount(t);
  await p.evaluate(() => { w.updateConfig(s => s + ' '); w.updateConfig(s => s + '  '); });
  await p.waitForFunction(() => w.undoCount === 2);
  for (const [action, count] of [['handleUndo', 1], ['handleRedo', 2]]) {
    await p.evaluate(action => { w[action](); void w.handleSwitchWorkDir('D2'); }, action);
    await p.waitForFunction(count => w.undoCount === count, count);
    assert.deepEqual(await p.evaluate(() => [dir, w.expectedWorkDir, w.rawConfig.slice(w.savedConfig.length),
      !!document.querySelector('[role=dialog]')]), ['D1', 'D1', count === 1 ? ' ' : '   ', false]);
  }
});

test('AS3B-08 legacy committed activation consumes content without a second prompt', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    b.activateProfile = async () => { calls.push(1); return { ok: true, check: { skipped: true }, content: '{"dns":{}}' }; };
    void w.handleActivateProfile('one');
  });
  await p.waitForFunction(() => !w.saving && w.rawConfig.includes('dns'));
  assert.deepEqual(await p.evaluate(() => [calls.length, w.isDirty, !!document.querySelector('[role=dialog]')]), [1, false, false]);
});

test('AS3B-10 a stale companion retry cannot lock the next binding', async t => {
  const p = await mount(t);
  await p.evaluate(() => {
    const wait = barrier();
    window.count = 0;
    b.readFile = async () => {
      if (++count > 1) await wait;
      return { content: '[]', workDir: 'foreign' };
    };
  });
  await edit(p, '{"providers":[{"tag":"P","type":"local","path":"source/p.json"}]}');
  await p.waitForFunction(() => count === 2);
  await edit(p, '{}');
  await p.evaluate(() => release());
  await p.waitForFunction(() => !w.companionsLoading && !w.saving);
  await p.evaluate(() => w.handleSaveConfig());
  assert.deepEqual(await p.evaluate(() => [w.failure, writes.length]), ['', 1]);
});

test('B1 malformed provider, rule and deep unreferenced source keep offline files, drafts, history and backups', async t => {
  const p = await mount(t, false, 'offline');
  await edit(p, '{"log":{}}');
  await p.evaluate(() => w.handleSaveConfig());
  await p.waitForFunction(() => !w.isDirty && w.backups.length === 1);
  await edit(p, '{"dns":{}}');
  await edit(p, '{"route":{}}');
  await p.evaluate(() => w.handleUndo());
  await p.waitForFunction(() => w.redoCount === 1);
  const snapshot = () => p.evaluate(async () => [
    [...backend.files], await backend.listBackups(), await backend.readBackup(w.backups[0].name),
    w.rawConfig, w.savedConfig, w.undoCount, w.redoCount, w.workspaceEpoch, w.configFiles
  ]);
  const original = await snapshot();
  async function importZip(config, source, path = 'source/p.json') {
    const bytes = zip(['config.json', JSON.stringify(config)], [path, source]);
    await p.evaluate(data => {
      window.done = w.handleUniversalImport(new File([Uint8Array.from(data)], 'sample.zip'));
    }, [...new Uint8Array(bytes)]);
    await accept(p);
    await p.evaluate(() => done);
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const local = { type: 'local', tag: 'P', path: 'source/p.json' };
  for (const [config, source, path] of [
    [{ providers: [local] }, '{'],
    [{ route: { rule_set: [{ ...local, format: 'source' }] } }, '{}'],
    [{ outbounds: [] }, '{', 'source/direct.json'],
    [{ outbounds: [] }, '{', 'source/a.jsonc'],
    [{ outbounds: [] }, '{', 'source/a/b.JSONC'],
    [{ outbounds: [] }, '', 'source/empty.json'],
    [{ outbounds: [] }, ' \n\t', 'source/a/white.jsonc'],
    [{ outbounds: [] }, '// no body\n/* empty */', 'source/ui/comment.jsonc'],
    [{ outbounds: [] }, '# upload=1\n', 'source/list/meta.json'],
    [{ outbounds: [] }, '# total=2\n// comment', 'source/meta.jsonc'],
    [{ outbounds: [] }, '{', 'source/lists/unused.json'],
    [{ outbounds: [] }, '['.repeat(30000) + ']'.repeat(30000)]
  ]) {
    await importZip(config, source, path);
    assert.equal(await p.evaluate(() => w.toast?.ok), false, path);
    assert.deepEqual(await snapshot(), original);
  }
  await importZip({ providers: [local] }, '[]');
  assert.deepEqual(await p.evaluate(() => [w.toast.ok, w.undoCount, w.backups.length,
    w.workspaceEpoch, backend.files.size, w.isDirty]), [true, 0, 0, original[7] + 1, 2, false]);
});

test('AS-F1 P1-01 ProfilesCard sends createOnly even when an external creator races the list', async t => {
  const p = await mount(t, false, 'http', httpSetup);
  await edit(p, '{"dns":{}}');
  await p.evaluate(() => {
    const fallback = window.fetch;
    window.fetch = async (url, init) => {
      if (url !== '/api/profiles/save') return fallback(url, init);
      writes.push(JSON.parse(init.body));
      return Response.json({ code: 'PROFILE_EXISTS', error: 'exists', workDir: 'A' }, { status: 409 });
    };
  });
  await p.getByLabel('方案名', { exact: true }).fill('daily');
  await p.getByRole('button', { name: '另存当前为方案' }).click();
  await p.waitForFunction(() => w.toast?.ok === false);
  assert.deepEqual(await p.evaluate(() => [writes, w.failure, w.isDirty]), [
    [{ name: 'daily', content: '{"dns":{}}', createOnly: true, expectedWorkDir: 'A' }], '', true
  ]);
  assert.equal(await p.getByLabel('方案名', { exact: true }).inputValue(), 'daily');
});

for (const method of ['listBackups', 'readBackup', 'getBox4Extra', 'listProfiles']) {
  test('AS-F1 P1-02 persistent GET lock on ' + method, async t => {
    const p = await mount(t, false, 'http', httpSetup);
    await edit(p, '{"log":{}}');
    await p.evaluate(async method => {
      const bridge = w.bridge;
      for (const data of [{ code: 'PROFILE_EXISTS' }, { code: 'STALE_WRITE' }, { check: { skipped: true } }]) {
        window.fetch = async () => Response.json({ ...data, workDir: 'A' }, { status: 409 });
        await bridge[method]('a.bak').catch(() => {});
      }
      await new Promise(requestAnimationFrame);
      if (w.failure || w.bridge !== bridge) throw new Error('non-workspace conflict locked editor');
      window.fetch = async (url, init) => {
        if (init.method === 'POST') writes.push(url);
        if (method === 'listBackups') return Response.json({ workDir: 'A', backups: [], code: 'WORKSPACE_MISMATCH' });
        if (method === 'listProfiles') return Response.json({ workDir: 'B', profiles: [] });
        if (method === 'readBackup') return Response.json({ workDir: 'B' }, { status: 404 });
        return Response.json({ code: 'WORKSPACE_MISMATCH' }, { status: 409 });
      };
      await bridge[method]('a.bak').catch(() => {});
    }, method);
    await p.waitForFunction(() => !!w.failure);
    assert.deepEqual(await p.evaluate(async () => {
      await w.handleSaveConfig();
      await w.bridge.saveProfile('x', '{}').catch(() => {});
      return [w.rawConfig, w.undoCount, writes.length, w.isDirty];
    }), ['{"log":{}}', 1, 0, true]);
  });
}

test('AS-F1 P1-02 a late GET conflict cannot lock a new epoch', async t => {
  const p = await mount(t, false, 'http', httpSetup);
  await p.evaluate(async () => {
    const fallback = window.fetch;
    const wait = barrier();
    window.fetch = async url => {
      if (url.startsWith('/api/box4/extra')) {
        await wait;
        return Response.json({ code: 'WORKSPACE_MISMATCH' }, { status: 409 });
      }
      return fallback(url);
    };
    window.pending = w.bridge.getBox4Extra().catch(() => {});
    await w.handleSwitchConfigFile('B.json');
  });
  await p.waitForFunction(() => w.activeConfigFile === 'B.json');
  await p.evaluate(() => { release(); return pending; });
  await edit(p, '{"new":true}');
  assert.equal(await p.evaluate(() => w.failure), '');
});
