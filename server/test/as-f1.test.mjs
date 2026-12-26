import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { editor } from './fixtures.mjs';

test('AS-F1 P2-02 GET checks every expected directory against the same snapshot', async t => {
  const { api, dir, root, put, file } = await editor(t);
  const q = d => 'expectedWorkDir=' + encodeURIComponent(d);
  const header = { 'X-SB-WorkDir': dir };
  for (const [query, headers] of [[q(root), header], [q(dir), { 'X-SB-WorkDir': root }],
    [q(dir) + '&' + q(root), header], [q(''), header]]) {
    const result = await api('profiles?' + query, undefined, headers);
    assert.deepEqual([result.status, result.code, result.workDir], [409, 'WORKSPACE_MISMATCH', dir]);
  }
  put('目录 + 文档/config.json', '{}');
  const next = file('目录 + 文档');
  assert.equal((await api('env/workdir', { workDir: next })).status, 200);
  for (const route of ['backups', 'profiles', 'box4/extra', 'fs/read?rel=config.json']) {
    const get = d => api(route + (route.includes('?') ? '&' : '?') + q(d));
    assert.equal((await get(next)).status, 200);
    assert.equal((await get(dir)).status, 409);
  }
});

test('AS-F1 P1-01/04 preserve leading spaces through reads, writes and every profile operation', async t => {
  const { api, put, read } = await editor(t);
  const rel = ' config.json', name = ' daily';
  put('sing-box/' + rel, '{"v":0}');
  assert.ok((await api('fs/configs')).files.includes(rel));
  const get = rel => api('fs/read?rel=' + encodeURIComponent(rel));
  assert.equal((await get(rel)).content, '{"v":0}');
  const { backupName } = await api('fs/write', { rel, content: '{"v":1}' });
  assert.ok(backupName.startsWith(rel));
  assert.equal((await api('backups/read?name=' + encodeURIComponent(backupName))).content, '{"v":0}');
  assert.equal((await get(rel)).content, '{"v":1}');
  assert.equal((await api('backups/read?name=dir/' + encodeURIComponent(backupName))).status, 400);
  const save = (name, content, createOnly = true) => api('profiles/save', { name, content, createOnly });
  assert.equal((await save('daily', '{}')).status, 200);
  assert.equal((await save(name, '{"p":1}')).name, name);
  const collision = await save(name, '{}');
  assert.deepEqual([collision.status, collision.code], [409, 'PROFILE_EXISTS']);
  assert.equal((await save(name, '{}', null)).status, 400);
  assert.equal((await save(name, '{"p":2}', false)).status, 200);
  assert.ok((await api('profiles')).profiles.some(p => p.name === name));
  assert.equal((await api('profiles/activate', { name, targetConfig: rel, forceSkipCheck: true })).status, 200);
  assert.equal(read('sing-box/' + rel), '{"p":2}');
  assert.equal(read('sing-box/config.json'), '{}');
  assert.equal((await api('profiles/rename', { from: name, to: ' other' })).name, ' other');
  assert.equal((await api('profiles/delete', { name: ' other' })).status, 200);
  assert.equal(read('sing-box/.editor-profiles/daily.json'), '{}');
  for (const bad of ['/config.json', '\\config.json', 'C:config.json', '../config.json', 'a\0b']) {
    assert.equal((await get(bad)).status, 400);
    assert.equal((await api('fs/write', { rel: bad, content: 'invalid' })).status, 400);
    assert.equal((await save(bad, '{}')).status, 400);
  }
  assert.equal(read('sing-box/config.json'), '{}');
});

test('AS-F1 P1-04 directory listings exclude junctions even before a discarded parent segment', async t => {
  const { api, file, put } = await editor(t);
  put('other/hidden.json', '{}');
  for (const dir of ['configs', '.editor-backups', '.editor-profiles', 'link.json']) {
    fs.symlinkSync(file('other'), file('sing-box/' + dir), 'junction');
  }
  assert.deepEqual((await api('fs/configs')).files, ['config.json']);
  assert.deepEqual((await api('fs/list')).entries.map(e => e.name), ['config.json']);
  for (const route of ['backups', 'profiles', 'fs/list?rel=configs', 'fs/read?rel=configs/../config.json']) {
    assert.equal((await api(route)).status, 400);
  }
});

test('AS-F1 P1-05 inner JSONC escapes on reads, writes, backups, profiles and start', async t => {
  const { api, put, read } = await editor(t);
  const rel = 'config.json', bak = 'configs_a.jsonc.20261225-010203.000-00000001.bak';
  const valid = String.raw`// "\uD800"
    {"a":"\uD800\uDC00","b":"\\uD800","c":"�\uFFFD", /* "\udfff" */}`;
  for (const content of [String.raw`{"a":"\ud800"}`, String.raw`{"\udfff":1}`,
    String.raw`{"a":"\ud800\\udfff","a":1}`, valid]) {
    const good = content === valid;
    for (const [path, route] of [['config.json', 'fs/read?rel=config.json'],
      ['.editor-backups/' + bak, 'backups/read?name=' + bak]]) {
      put('sing-box/' + path, content);
      const r = await api(route);
      assert.deepEqual([r.status, r.content], good ? [200, content] : [422, undefined]);
    }
    const precheck = await api('service', { action: 'restart' });
    assert.equal(precheck.ok, false);
    assert.match(precheck.message, good ? /内核/ : /JSONC/);
    put('sing-box/config.json', '{}');
    assert.equal((await api('fs/write', { rel, content })).status, good ? 200 : 400);
    assert.equal(read('sing-box/config.json'), good ? content : '{}');
    assert.equal((await api('profiles/save', { name: 'test', content })).status, good ? 200 : 400);
    assert.equal((await api('fs/write', { rel: 'app.log', content })).status, 200);
    assert.equal((await api('fs/read?rel=app.log')).content, content);
    put('sing-box/.editor-backups/app.log.bak', content);
    assert.equal((await api('backups/read?name=app.log.bak')).content, content);
  }
});
