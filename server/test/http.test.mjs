import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import zlib from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { editor, listen } from './fixtures.mjs';

const cfg = 'sing-box/config.json';

test('ASB-04 reads retain their original absolute directory across a workspace switch', async t => {
  const { api, dir, file, put } = await editor(t);
  const next = file('alternate');
  put('alternate/config.json', '{"b":true}');
  put('alternate/source/local.json', '[]');
  const first = await api('fs/read?rel=config.json');
  assert.equal((await api('env/workdir', { workDir: next, expectedWorkDir: dir })).status, 200);
  assert.equal((await api('env')).workDir, next);
  assert.deepEqual([first.workDir, first.content], [dir, '{}']);
  for (const [rel, status] of [['config.json', 200], ['source/local.json', 200], ['source/missing.json', 404]]) {
    const result = await api('fs/read?rel=' + rel);
    assert.deepEqual([result.workDir, result.status], [next, status]);
  }
});

test('ASB-06 missing static resources never return the SPA shell', async t => {
  const { base, put } = await editor(t);
  put('dist/index.html', 'app shell');
  for (const target of ['/assets/nonexistent.js', '/assets/unknown', '/missing.js?v=1', '/a.MJS',
    '/a.css', '/a.map', '/a.svg', '/a.png', '/a.ico', '/a.woff2', '/a.webmanifest', '/a.json']) {
    const response = await fetch(base + target);
    assert.equal(response.status, 404, target);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(response.headers.get('content-type') ?? '', /text\/html/);
    assert.notEqual(await response.text(), 'app shell');
  }
  const route = await fetch(base + '/editor/config');
  assert.equal(route.status, 200);
  assert.equal(await route.text(), 'app shell');
});

test('A-04 gzip failure has one completed error response', async t => {
  const { server, put } = await editor(t);
  put('dist/fail.js', 'a'.repeat(1200));
  const req = { method: 'GET', url: '/fail.js', headers: { 'accept-encoding': 'gzip' } };
  const statuses = [];
  const res = {
    writeHead(code) { statuses.push(code); this.headersSent = true; },
    end() { this.writableEnded = true; }
  };
  const original = Object.getOwnPropertyDescriptor(zlib, 'gzipSync');
  try {
    Object.defineProperty(zlib, 'gzipSync', { ...original, value() { throw new Error('injected'); } });
    await server.listeners('request')[0](req, res);
  } finally { Object.defineProperty(zlib, 'gzipSync', original); }
  assert.deepEqual(statuses, [500]);
  assert.equal(res.writableEnded, true);
});

test('A-30 gzip negotiation and cache revalidation', async t => {
  const { base, put, file } = await editor(t);
  const get = encoding => fetch(base + '/app.js', { headers: { 'accept-encoding': encoding } });
  put('dist/app.js', 'a'.repeat(2048));
  const plain = await get('gzip;q=0, *;q=1');
  assert.equal(plain.headers.get('content-encoding'), null);
  await plain.text();
  for (const [c, time, length] of [['a', 100, 2048], ['b', 200, 2048], ['c', 200, 2049]]) {
    put('dist/app.js', c.repeat(length));
    fs.utimesSync(file('dist/app.js'), time, time);
    const resp = await get('GZIP;q=0.8');
    assert.equal(resp.headers.get('content-encoding'), 'gzip');
    assert.equal(await resp.text(), c.repeat(length));
  }
});

test('A-07 stale workDir fails on every mutation path before side effects', async t => {
  const { api, root, dir, read } = await editor(t);
  for (const route of ['fs/write', 'file', 'env/workdir', 'service', 'profiles/save', 'profiles/delete',
    'profiles/rename', 'profiles/activate', 'box4/update', 'box4/fix-cgnat', 'sub/fetch']) {
    for (const [body, headers] of [[{ expectedWorkDir: root }, {}], [{}, { 'X-SB-WorkDir': root }]]) {
      const r = await api(route, { rel: 'config.json', content: '{"stale":1}', ...body }, headers);
      assert.equal(r.status, 409, route);
      assert.equal(r.error, 'workDir mismatch');
    }
  }
  assert.equal(read(cfg), '{}');
  assert.equal((await api('file', { expectedWorkDir: dir + '/.', rel: 'config.json', content: '{}' })).status, 200);
});

test('A-08 no missing, coerced or blank content', async t => {
  const { api, read } = await editor(t);
  for (const content of [undefined, 42, null, {}, ' ', '']) {
    assert.equal((await api('fs/write', { rel: 'config.json', content })).status, 400);
    assert.equal(read(cfg), '{}');
  }
});

test('A-12 bounded disk read', async t => {
  const { api, put, dir } = await editor(t);
  const bytes = 'a'.repeat(16 * 1024 * 1024 + 1);
  put('sing-box/large', bytes);
  const result = await api('fs/read?rel=large');
  assert.deepEqual([result.status, result.workDir], [413, dir]);
});

test('A-31 structured 413 before disconnect', async t => {
  const { api } = await editor(t);
  const bytes = 'a'.repeat(16 * 1024 * 1024 + 1);
  const r = await api('fs/write', { rel: 'config.json', content: bytes });
  assert.equal(r.status, 413);
  assert.equal(r.ok, false);
});

test('A-34 status codes for invalid routes and empty names', async t => {
  const { api } = await editor(t);
  assert.equal((await api('profiles/delete', {})).status, 400);
  assert.equal((await api('profiles/unrecognized', {})).status, 405);
  assert.deepEqual((await api('fs/list?rel=config.json')).entries, []);
});

test('A-46 duplicate extension identifies a single existing profile', async t => {
  const { api, read } = await editor(t);
  const save = (name, content) => api('profiles/save', { name, content });
  await save('lab', '{"first":1}');
  const second = await save('lab.json.json', '{"second":2}');
  assert.equal(second.name, 'lab.json');
  await save(second.name, '{"updated":3}');
  assert.equal(read('sing-box/.editor-profiles/lab.json'), '{"first":1}');
  assert.equal((await api('profiles/activate', { name: second.name, forceSkipCheck: true })).content, '{"updated":3}');
  assert.equal((await api('profiles/rename', { from: second.name, to: 'second' })).status, 200);
  await api('profiles/delete', { name: 'second' });
  assert.deepEqual((await api('profiles')).profiles.map(p => p.name), ['lab']);
});

test('D-P0-05 profile JSONC validation at save and activation', async t => {
  const { api, read, put } = await editor(t);
  const save = content => api('profiles/save', { name: 'test', content });
  for (const v of [undefined, '{}/*', '{"a":1,,}', '[]', 'null', '{,}', '']) assert.equal((await save(v)).status, 400);
  assert.equal((await save('/*ok*/{"a":",]",}')).status, 200);
  const invalidUtf8 = Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  for (const broken of ['[]', '{"a":1,,}', '{}/*', invalidUtf8]) {
    put('sing-box/.editor-profiles/test.json', broken);
    for (const targetConfig of [undefined, 'alternate.json']) {
      const r = await api('profiles/activate', { name: 'test', targetConfig, forceSkipCheck: true });
      assert.deepEqual([r.status, r.ok, r.rel], [422, false, targetConfig ?? 'config.json']);
      assert.ok(r.error);
      assert.equal(read(cfg), '{}');
      assert.throws(() => read('sing-box/alternate.json'), { code: 'ENOENT' });
    }
  }
  const valid = '/* valid replacement character \uFFFD */{"value":1,}';
  put('sing-box/.editor-profiles/test.json', valid);
  assert.equal((await api('profiles/activate', { name: 'test', forceSkipCheck: true })).status, 200);
  assert.equal(read(cfg), valid);
});

test('D-P0-05 skipped check needs explicit boolean true', async t => {
  const { api, put, read } = await editor(t);
  put('sing-box/.editor-profiles/test.json', '{"a":1}');
  const activate = forceSkipCheck => api('profiles/activate', { name: 'test', forceSkipCheck });
  for (const flag of [undefined, 'true', 1]) {
    const r = await activate(flag);
    assert.deepEqual([r.status, r.ok, r.skipped, r.needsConfirm], [409, false, true, true]);
  }
  assert.equal(read(cfg), '{}');
  assert.equal((await activate(true)).status, 200);
  assert.equal(read(cfg), '{"a":1}');
});

test('D-P0-03 backup failure aborts file, profile, box4 and subscription writes', async t => {
  const { put, read, api } = await editor(t);
  const url = await listen(t, http.createServer((_, res) => res.end('socks://one.invalid:1080')));
  put('sing-box/source/cache.json', '{"outbounds":[]}');
  put('sing-box/.editor-profiles/p.json', '{"new":1}');
  put('sing-box/.editor-backups', 'not a directory');
  for (const [route, body, file] of [
    ['fs/write', { rel: 'config.json', content: '{"new":1}', backup: false }, cfg],
    ['profiles/save', { name: 'p', content: '{}' }, 'sing-box/.editor-profiles/p.json'],
    ['profiles/activate', { name: 'p', forceSkipCheck: true }, cfg],
    ['box4/update', { BLOCK_QUIC: 1 }, 'scripts/tproxy.conf'],
    ['sub/fetch', { url, savePath: 'source/cache.json' }, 'sing-box/source/cache.json']
  ]) {
    const before = read(file);
    assert.equal((await api(route, body)).status, 500, route);
    assert.equal(read(file), before);
  }
});

test('D-P0-01 normalized config and local rules including batch tags are protected', async t => {
  const { put, api } = await editor(t);
  const url = await listen(t, http.createServer((_, res) => res.end('socks://one.invalid:1080')));
  put(cfg, JSON.stringify({ route: { rule_set: [{ tag: ['a', 'b'], type: 'local', path: './source/{tag}.json' }] } }));
  put('sing-box/source/r.json', '{"rules":[]}');
  for (const savePath of ['source/../config.json', 'configs/main.json', 'source/a.json', 'source/r.json']) {
    assert.equal((await api('sub/fetch', { url, savePath })).status, 409, savePath);
  }
});

test('A-26 partial conversion leaves last snapshot intact', async t => {
  const { put, read, api } = await editor(t);
  const upstream = http.createServer((_, res) => res.end(
    'proxies:\n  - {type: socks5, name: one, server: a, port: 1}\n  - {name: bad, type: unsupported}'));
  const url = await listen(t, upstream);
  put('sing-box/source/cache.json', '{"outbounds":[]}');
  const r = await api('sub/fetch', { url, savePath: 'source/cache.json' });
  assert.deepEqual([r.status, r.nodeCount, r.total], [422, 1, 2]);
  assert.equal(read('sing-box/source/cache.json'), '{"outbounds":[]}');
});

test('A-47 serialized fetch and backup survive out-of-order network timing', async t => {
  const { api, read } = await editor(t);
  let hit = 0, active = 0, peak = 0, seen;
  const ready = new Promise(resolve => { seen = resolve; });
  const url = await listen(t, http.createServer(async (_, res) => {
    const n = ++hit;
    peak = Math.max(peak, ++active);
    if (n === 1) { seen(); await delay(100); }
    res.end('socks://one.invalid:1080#n' + n);
    active--;
  }));
  const first = api('sub/fetch', { url, savePath: 'source/cache.json' });
  await ready;
  const second = api('sub/fetch', { url, savePath: './source/cache.json' });
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual([a.status, b.status, peak], [200, 200, 1]);
  assert.match(read('sing-box/source/cache.json'), /"n2"/);
  assert.match(read('sing-box/.editor-backups/' + b.backupName), /"n1"/);
});

test('A-07 stale in-flight subscription cannot commit after a directory switch', async t => {
  const { api, file, put, dir } = await editor(t);
  let ready, finish;
  const started = new Promise(resolve => { ready = resolve; });
  const url = await listen(t, http.createServer((_, res) => {
    finish = () => res.end('socks://one.invalid:1080');
    ready();
  }));
  put('alternate/config.json', '{}');
  const pending = api('sub/fetch', { url, expectedWorkDir: dir, savePath: 'source/cache.json' });
  await started;
  assert.equal((await api('env/workdir', { workDir: file('alternate') })).status, 200);
  finish();
  const stale = await pending;
  assert.deepEqual([stale.status, stale.code, stale.workDir], [409, 'STALE_WRITE', file('alternate')]);
  for (const folder of ['alternate', 'sing-box']) assert.ok(!fs.existsSync(file(folder + '/source/cache.json')));
});

test('A-35 absent flags stay optional instead of false, zero or null', async t => {
  const { api } = await editor(t);
  const info = await api('box4/extra');
  for (const field of ['blockQuic', 'perfMode', 'proxyIpv6', 'appProxyEnable']) {
    assert.equal(info[field], undefined);
  }
});

async function delayedFetch(t, api, savePath = 'source/cache.json') {
  let release, ready;
  const started = new Promise(resolve => { ready = resolve; });
  const upstream = http.createServer((_, res) => {
    release = () => res.end('socks://one.invalid:1080');
    ready();
  });
  const url = await listen(t, upstream);
  const pending = api('sub/fetch', { url, savePath, proxyUrl: 'direct' });
  await Promise.race([started, pending.then(result => assert.fail('fetch returned early: ' + result.status))]);
  return async () => { release(); upstream.close(); return pending; };
}

test('A5 A→B→A invalidates an earlier fetch even with unchanged file bytes', async t => {
  const { api, dir, put, file, read } = await editor(t);
  put('sing-box/source/cache.json', '{"outbounds":[]}');
  put('alternate/config.json', '{}');
  const finish = await delayedFetch(t, api);
  for (const workDir of [file('alternate'), dir]) assert.equal((await api('env/workdir', { workDir })).status, 200);
  const r = await finish();
  assert.deepEqual([r.status, r.code, r.workDir], [409, 'STALE_WRITE', dir]);
  assert.equal(read('sing-box/source/cache.json'), '{"outbounds":[]}');
  assert.deepEqual((await api('backups')).backups, []);
});

test('A5 same-path saves, including identical content and profile activation, win against delayed pulls', async t => {
  const { api, put, read } = await editor(t);
  const rel = './source/cache.json';
  const content = '{"outbounds":[]}';
  put('sing-box/source/cache.json', content);
  await api('profiles/save', { name: 'new', content });
  for (const [route, payload] of [['fs/write', { rel, content }], ['file', { rel, content: content + '\n' }],
    ['profiles/activate', { name: 'new', targetConfig: rel, forceSkipCheck: true }]]) {
    const finish = await delayedFetch(t, api);
    assert.equal((await api(route, payload)).status, 200);
    const before = (await api('backups')).backups;
    const result = await finish();
    assert.deepEqual([result.status, result.code], [409, 'STALE_WRITE']);
    assert.deepEqual((await api('backups')).backups, before);
    assert.equal(read('sing-box/source/cache.json'), payload.content ?? content);
  }
});

test('A5 unrelated or failed saves do not invalidate subscriptions', async t => {
  const { api, read } = await editor(t);
  const finish = await delayedFetch(t, api);
  assert.equal((await api('fs/write', { rel: 'config.json', content: '{}' })).status, 200);
  assert.equal((await api('fs/write', { rel: 'source/cache.json', content: '' })).status, 400);
  assert.equal((await finish()).status, 200);
  assert.match(read('sing-box/source/cache.json'), /one\.invalid/);
});

test('A5 box4 updates invalidate a pending write to the same file', async t => {
  const { api, root, read, put } = await editor(t);
  put('config.json', '{}');
  put('scripts/tproxy.conf', '');
  assert.equal((await api('env/workdir', { workDir: root })).workDir, root);
  const finish = await delayedFetch(t, api, 'scripts/tproxy.conf');
  assert.equal((await api('box4/update', { BLOCK_QUIC: true })).status, 200);
  const result = await finish();
  assert.deepEqual([result.status, result.code], [409, 'STALE_WRITE']);
  assert.match(read('scripts/tproxy.conf'), /BLOCK_QUIC=1/);
});
