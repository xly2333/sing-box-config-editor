import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../../scripts/zip-utils.mjs';
import { fixture, replaceGlobal } from './w1dFixture.mjs';

const m = fixture();
const main = ['config.json', '{"outbounds":[]}'];

// Write independent ZIP32 records in memory. Both headers can deliberately
// agree on the wrong size or CRC, so checking only header consistency fails.
function zip(...entries) {
  const chunks = [], records = [];
  let offset = 0;
  for (const [path, text, declared, crc, method = 8] of entries) {
    const name = Buffer.from(path), raw = Buffer.from(text);
    const body = method ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc ?? crc32(raw), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(declared ?? raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, name, body);
    records.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(records), tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50);
  tail.writeUInt16LE(entries.length, 8);
  tail.writeUInt16LE(entries.length, 10);
  tail.writeUInt32LE(cd.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...chunks, cd, tail])).buffer;
}

test('B-P1-31 actual inflated length wins over both size fields', async () => {
  const limit = 4 * 1024 * 1024;
  const body = '{}'.padEnd(limit);
  const valid = await m.extractZipWorkspace(zip(['config.json', body]));
  assert.equal(valid.files['config.json'].length, limit);
  await assert.rejects(m.extractZipWorkspace(zip(['config.json', body + ' ', 2])), /超限/);
});

test('B-P1-32 reject corrupt companion CRC, offset, truncated or duplicate records', async () => {
  const bad = zip(main, ['note.json', '{}']);
  new DataView(bad).setUint32(bad.byteLength - 22 - 9 - 4, 0xffffffff, true);
  for (const buf of [zip(main, ['source/r.json', '{}', 2, 7]), bad, zip(main).slice(0, -1), zip(main, main)]) {
    await assert.rejects(m.extractZipWorkspace(buf));
  }
});

test('B-P0-07 D-P0-04 bad import preserves primary, backups and virtual environment', async () => {
  const b = new m.OfflineBridge();
  await b.writeFile('config.json', '{"log":{}}');
  const backups = await b.listBackups();
  assert.equal(backups.length, 1);
  const before = await b.readBackup(backups[0].name);
  for (const buf of [zip(), zip(['notes.txt', 'foo']), zip(['scripts/tproxy.conf', 'PROXY_MODE=2']),
    zip(['config.json', '[']), zip(['config.json', '{"outbounds":1}']), zip(['source/r.json', '{"rules":[]}'])]) {
    let ok, reloads = 0;
    await m.importExternalFile(b, new File([buf], 'bad.zip'), {
      notify: (_, success = true) => { ok = success; },
      loadWorkspace: async () => { reloads++; }
    });
    assert.equal(ok, false);
    assert.equal(reloads, 0);
    assert.deepEqual(await b.listBackups(), backups);
    assert.equal(await b.readBackup(backups[0].name), before);
    assert.equal((await b.readFile('config.json')).content, '{"log":{}}');
    assert.equal((await b.getEnv()).box4, null);
  }
  assert.throws(() => b.importWorkspaceBundle({ 'config.json': 'null' }));
  assert.deepEqual(await b.listBackups(), backups);
});

test('D-P1-06 valid nested config is selectable, irrelevant files are ignored', async () => {
  const result = await m.extractZipWorkspace(zip(['other.json', '{"rules":[]}'],
    ['confdir/work.jsonc', main[1], undefined, undefined, 0]));
  assert.equal(result.primaryConfig, 'confdir/work.jsonc');
  const b = new m.OfflineBridge();
  b.importWorkspaceBundle(result.files, result.box4, result.primaryConfig);
  for (const path of ['package.json', 'tsconfig.json', 'config.json.bak', 'notes.txt', 'configs/x.json']) {
    await b.writeFile(path, '{}');
  }
  assert.deepEqual((await b.listConfigFiles()).sort(), ['confdir/work.jsonc', 'configs/x.json', 'other.json']);
});

test('D-P0-02 B-P1-39 normalized Offline name conflict does not remove either profile', async () => {
  const b = new m.OfflineBridge();
  await b.saveProfile('A', '{}');
  await b.saveProfile('B', '{"route":{}}');
  await assert.rejects(b.renameProfile('A', ' B.json '));
  assert.equal((await b.listProfiles()).length, 2);
  assert.equal((await b.activateProfile('B', undefined, { forceSkipCheck: true })).content, '{"route":{}}');
});

test('D-P0-05 D-P1-05 Offline syntax, skipped and force confirmation are distinct', async () => {
  const b = new m.OfflineBridge();
  for (const text of ['[]', 'null', '[', '1', '', '{} {}']) {
    const result = await b.checkConfig(text);
    assert(result.skipped && !result.ok);
    await assert.rejects(b.saveProfile('A', text));
  }
  const valid = '//c\n{"log":{},}';
  await b.saveProfile('A', valid);
  const skipped = await b.activateProfile('A');
  assert(!skipped.ok && skipped.needsConfirm && skipped.skipped);
  assert.equal((await b.listBackups()).length, 0);
  assert((await b.activateProfile('A', undefined, { forceSkipCheck: true })).ok);
  b.profiles.get('A').content = '[]';
  assert(!(await b.activateProfile('A', undefined, { forceSkipCheck: true })).ok);
});

test('D-P0-05 Offline blank target matches Node and Go, missing delete rejects', async () => {
  const b = new m.OfflineBridge();
  await b.saveProfile('A', '{"route":{}}');
  assert((await b.activateProfile('A', '   ', { forceSkipCheck: true })).ok);
  assert.equal((await b.readFile('config.json')).content, '{"route":{}}');
  await assert.rejects(b.deleteProfile('absent'));
});

test('B-P0-07 old Offline activation cannot overwrite a newly imported workspace', async () => {
  const b = new m.OfflineBridge();
  await b.saveProfile('A', '{"route":{}}');
  const request = b.activateProfile('A', 'config.json', { forceSkipCheck: true });
  b.importWorkspaceBundle({ 'config.json': main[1] });
  assert(!(await request).ok);
  assert.equal((await b.readFile('config.json')).content, main[1]);
  assert.deepEqual(await b.listBackups(), []);
});

test('HTTP activate forwards legacy nested skipped without requesting an already-committed retry', async t => {
  const h = new m.HttpBridge();
  replaceGlobal(t, 'fetch', async () => Response.json({
    ok: true, content: '{}', check: { skipped: true, ok: false, output: 'missing kernel' }
  }));
  const result = await h.activateProfile('A');
  assert(result.ok && result.skipped && !result.needsConfirm);
});

test('B-P1-33 failed reads and invalid contents never synthesize empty rule sets', async () => {
  const tags = ['gone', 'denied', 'bad', 'empty', 'valid'];
  const text = JSON.stringify({
    route: { rule_set: [{ type: 'local', tag: tags, path: './{tag}', format: 'source' }] },
    outbound_providers: tags.map(tag => ({ tag, path: './' + tag }))
  });
  const bridge = { async readFile(path) {
    if (path === 'gone') throw Object.assign(Error('absent'), { status: 404 });
    if (path === 'denied') throw Object.assign(Error('access denied for file 404.json'), { status: 403 });
    return { content: path === 'bad' ? '[' : '' };
  } };
  const res = await m.readCompanionFiles(bridge, text, null, { valid: '{"rules":[],"outbounds":[]}' });
  assert.deepEqual(Object.keys(res.localRuleSets), ['valid']);
  assert.deepEqual(tags.map(t => res.localRuleSetMeta[t].status),
    ['missing', 'read_error', 'parse_error', 'parse_error', 'ok']);
  assert.equal(res.providerFiles.valid.relPath, 'valid');
  assert.equal(res.providerFiles.gone.notFound, true);
  assert.equal(res.providerFiles.denied.notFound, false);
  assert(res.providerFiles.denied.loadError);
  assert.equal(res.providerFiles.bad.raw, '[');
  assert(res.providerFiles.bad.parseError);
});

test('B-P1-34 plain import clears virtual Box4 and refreshes companions', async () => {
  const events = [];
  const text = '{"route":{"rules":[]}}';
  await m.importExternalFile({}, new File([text], 'new.json'), {
    setImportedBox4: x => events.push(x), updateConfig: x => events.push(x),
    applyCompanions: async (...args) => events.push(...args), notify: () => {}
  });
  assert.deepEqual(events, [null, text, text, null, {}]);
});

test('B-P1-41 stale refresh cannot reset draft or saved baseline in queued updates', () => {
  // Execute React updater functions in dispatch order without a DOM.
  const states = [];
  let index;
  const hooks = {
    useState(initial) {
      const i = index++;
      states[i] ??= initial;
      return [states[i], update => { states[i] = typeof update === 'function' ? update(states[i]) : update; }];
    },
    useRef: current => ({ current }), useEffect() {}, useCallback: fn => fn
  };
  const { useConfigHistory } = fixture(hooks);
  const render = () => { index = 0; return useConfigHistory({}); };
  render().setSavedConfig('A');
  render().resetHistory('A');
  const h = render();
  h.updateConfig('B');
  h.resetHistory('stale', h.revision);
  h.setSavedConfig('stale', h.revision);
  assert.equal(render().rawConfig, 'B');
  assert.equal(render().savedConfig, 'A');
  h.handleUndo();
  assert(!render().isDirty);
  h.handleRedo();
  assert.equal(render().rawConfig, 'B');
});

test('B-P1-40 C-P2-09 pending warmup falls back and directory switch invalidates cached reads', async t => {
  replaceGlobal(t, 'fetch', async () => Response.json({ content: 'new', ok: true }));
  const h = new m.HttpBridge(undefined, { rel: 'config.json', pending: new Promise(() => {}) });
  const timer = setTimeout;
  replaceGlobal(t, 'setTimeout', (fn, ms, ...args) => timer(fn, ms === 8000 ? 5 : ms, ...args));
  const deadline = new Promise(resolve => timer(() => resolve(null), 100));
  assert.equal((await Promise.race([h.readFile('config.json'), deadline]))?.content, 'new');
  const h2 = new m.HttpBridge(undefined, { rel: 'config.json', pending: Promise.resolve({ content: 'old' }) });
  await h2.setWorkDir('/new');
  assert.equal((await h2.readFile('config.json')).content, 'new');
});

test('D-P1-10 HTTP 422 retains check, rel and error, 404 and 409 remain distinguishable', async t => {
  const h = new m.HttpBridge();
  const failure = { ok: false, check: { ok: false, output: 'invalid' }, error: 'failed' };
  replaceGlobal(t, 'fetch', async url => {
    if (url.includes('/read')) return Response.json({ error: 'gone' }, { status: 404 });
    if (url.includes('/rename')) return Response.json({ error: 'exists' }, { status: 409 });
    return Response.json(failure, { status: 422 });
  });
  assert.deepEqual(await h.writeFile('alt.json', '{}'), { rel: 'alt.json', ...failure });
  assert.deepEqual(await h.activateProfile('alt'), failure);
  await assert.rejects(h.readFile('missing'), { status: 404 });
  await assert.rejects(h.renameProfile('a', 'b'), { status: 409 });
});

test('HTTP optional workDir headers, force flag and invalid success response', async t => {
  const h = new m.HttpBridge(), sent = [];
  replaceGlobal(t, 'fetch', async (_, init) => {
    sent.push(init);
    return init.body ? Response.json({ ok: true }) : new Response('broken');
  });
  const opts = { expectedWorkDir: '/new' };
  await h.writeFile('config.json', '{}', opts);
  await h.fetchSubscription({ ...opts, url: '' });
  await h.activateProfile('A', undefined, { ...opts, forceSkipCheck: true });
  for (const init of sent) {
    assert.equal(init.headers['X-SB-WorkDir'], '/new');
    assert.equal(JSON.parse(init.body).expectedWorkDir, '/new');
  }
  assert.equal(JSON.parse(sent[2].body).forceSkipCheck, true);
  await assert.rejects(h.readFile('bad'));
});

test('HTTP 409 confirmation preserves explicit diagnostics, HTTP 422 cannot report success', async t => {
  const h = new m.HttpBridge();
  const confirm = { ok: false, error: 'confirmation', skipped: true, needsConfirm: true,
    check: { ok: false, skipped: true, output: 'missing' } };
  replaceGlobal(t, 'fetch', async url => url.includes('/activate')
    ? Response.json(confirm, { status: 409 }) : Response.json({ ok: true }, { status: 422 }));
  assert.deepEqual(await h.activateProfile('alt'), confirm);
  const result = await h.writeFile('alt.json', '{}');
  assert.equal(result.ok, false);
  assert(result.error);
});

test('B-P1-33 provider with an invalid node list reports parse failure with raw input', async () => {
  const raw = '{"outbounds":[null]}';
  const data = '{"providers":[{"tag":"B","path":"./local"}]}';
  const { providerFiles } = await m.readCompanionFiles({}, data, null, { local: raw });
  assert(providerFiles.B.parseError);
  assert.equal(providerFiles.B.raw, raw);
});
