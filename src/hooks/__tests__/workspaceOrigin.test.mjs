import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edit, mount } from '../../components/__tests__/w2aBrowser.mjs';

test('ASB-04 a second mismatch preserves the draft and locks every writer until reload', async t => {
  const page = await mount(t);
  const original = await page.evaluate(() => w.rawConfig);
  await page.evaluate(async () => {
    const read = b.readFile;
    window.reads = 0;
    b.readFile = async f => { reads++; return { ...await read(f), workDir: 'D2' }; };
    await w.handleSwitchConfigFile('B.json');
    b.readFile = read;
  });
  await page.waitForFunction(() => !!w.failure && !w.loading);
  assert.deepEqual(await page.evaluate(async () => {
    await w.handleSaveConfig();
    let blocked = false;
    try { await w.bridge.writeFile('config.json', '{}'); } catch { blocked = true; }
    return [reads, w.rawConfig, w.activeConfigFile, blocked, writes.length];
  }), [2, original, 'config.json', true, 0]);
  await page.evaluate(() => w.retryLoad());
  await page.waitForFunction(() => !w.failure && !w.loading);
});

test('ASB-04 scoped HTTP reads normalize Windows paths, preserve POSIX case and reject foreign 404s', async t => {
  const page = await mount(t);
  assert.deepEqual(await page.evaluate(async () => {
    const dirs = ['c:/box/./', '/Box', '/box', '/Box', '/Box'];
    let count = 0;
    window.fetch = async () => {
      const n = count++;
      return Response.json({ workDir: dirs[n], content: String(n) }, { status: n < 3 ? 200 : 404 });
    };
    const a = await http('C:\\Box').readFile('config.json');
    const b = await http('/box').readFile('source/local.json');
    let mismatch = false;
    try { await http('/box').readFile('source/new.json'); }
    catch (e) { mismatch = e.message.includes('读取来源'); }
    return [a.content, b.content, b.workDir, mismatch, count];
  }), ['0', '2', '/box', true, 5]);
});

test('ASB-04 foreign companion data is never published or writable', async t => {
  const page = await mount(t);
  await page.evaluate(() => {
    const read = b.readFile;
    window.attempts = 0;
    b.readFile = async f => {
      if (f !== 'source/local.json') return read(f);
      attempts++;
      return { workDir: 'D2', content: '[{"tag":"wrong","type":"socks"}]' };
    };
  });
  await edit(page, '{"providers":[{"type":"local","tag":"p","path":"source/local.json"}]}');
  await page.waitForFunction(() => !!w.failure);
  assert.deepEqual(await page.evaluate(async () => {
    await w.handleSaveConfig();
    const ok = await w.handleSaveLocalProvider('p', []);
    return [attempts, !!w.providerFiles.p, ok, writes.length];
  }), [2, false, false, 0]);
});

test('ASB-04 a retry must positively identify its source after a mismatch', async t => {
  const page = await mount(t);
  await page.evaluate(async () => {
    let first = true;
    b.readFile = async () => {
      if (!first) return { content: '{"wrong":true}' };
      first = false;
      return { content: '{}', workDir: 'D2' };
    };
    await w.handleSwitchConfigFile('B.json');
  });
  await page.waitForFunction(() => !w.loading);
  assert.deepEqual(await page.evaluate(() => [!!w.failure, w.activeConfigFile, w.rawConfig === files['config.json']]),
    [true, 'config.json', true]);
});

test('ASB-04 companion retry blocks main saves and unlocks only after a verified response', async t => {
  const page = await mount(t);
  await page.evaluate(() => {
    const wait = barrier();
    window.attempts = 0;
    b.readFile = async () => {
      if (++attempts === 1) return { content: '[]', workDir: 'D2' };
      await wait;
      return { content: '[]', workDir: dir };
    };
  });
  await edit(page, '{"providers":[{"type":"local","tag":"p","path":"source/p.json"}]}');
  await page.waitForFunction(() => attempts === 2);
  await page.evaluate(() => w.handleSaveConfig());
  assert.equal(await page.evaluate(() => writes.length), 0);
  await page.evaluate(() => release());
  await page.waitForFunction(() => !w.companionsLoading && !!w.providerFiles.p);
  await page.evaluate(() => w.handleSaveConfig());
  assert.equal(await page.evaluate(() => writes.length), 1);
});

test('ASB-08 duplicate provider tags across spellings do not compete for one cache entry', async t => {
  const page = await mount(t);
  await page.evaluate(() => {
    window.reads = 0;
    b.readFile = async () => { reads++; return { content: '[]', workDir: dir }; };
  });
  const p = path => ({ tag: 'dup', type: 'local', path });
  await edit(page, JSON.stringify({ providers: [p('source/a.json')], outbound_providers: [p('source/b.json')] }));
  await page.waitForFunction(() => !w.companionsLoading);
  assert.deepEqual(await page.evaluate(() => [reads, !!w.providerFiles.dup?.loadError, !!w.providerFiles.dup?.raw,
    w.analysis.issues.some(issue => issue.id === 'dup-provider-dup')]), [0, true, false, true]);
});

test('ASB-07 discovery filters malformed env and fallback lists before publishing state', async t => {
  const page = await mount(t);
  for (const [input, fallback, expected] of [
    ['config.json', { length: 3 }, ['config.json']],
    [{ length: 2 }, [false, 'B.json'], ['config.json', 'B.json']],
    [[{}, null, 'config.json', 7, 'B.json', 'B.json'], [], ['config.json', 'B.json']]
  ]) {
    await page.evaluate(async ([input, fallback]) => {
      b.getEnv = async () => ({ workDir: dir, configFiles: input });
      b.listConfigFiles = async () => fallback;
      await w.refreshEnvStatus();
    }, [input, fallback]);
    assert.deepEqual(await page.evaluate(() => w.configFiles), expected);
    assert.equal(await page.evaluate(() => w.env.configFiles.every(s => typeof s === 'string')), true);
  }
});

test('ASB-08 empty providers do not hide outbound_providers and both lists contribute references', async t => {
  const page = await mount(t);
  await page.evaluate(() => {
    files['source/a.json'] = '[{"tag":"A","type":"socks"}]';
    files['source/b.json'] = '[{"tag":"B","type":"socks"}]';
  });
  const provider = tag => ({ tag, type: 'local', path: 'source/' + tag + '.json' });
  for (const mixed of [false, true]) {
    const tags = mixed ? ['a', 'b'] : ['b'];
    await edit(page, JSON.stringify({
      providers: mixed ? [provider('a')] : [], outbound_providers: [provider('b')],
      outbounds: [{ tag: 'select', type: 'selector', providers: tags }]
    }));
    await page.waitForFunction(() => !w.companionsLoading);
    assert.deepEqual(await page.evaluate(() => [
      w.analysis.providerFieldKey, w.analysis.providerTags, Object.keys(w.providerFiles).sort(),
      w.providerFiles.b?.nodes[0]?.tag,
      w.analysis.issues.some(i => i.id.startsWith('ref-ob-prov-') || i.id === 'unused-local-provider')
    ]), [mixed ? 'providers' : 'outbound_providers', tags, tags, 'B', false]);
  }
});
