import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MAX_BYTES } from '../fs-utils.mjs';
import { editor } from './fixtures.mjs';

test('A1 snapshot origins cover empty, populated, missing, invalid and mismatched requests', async t => {
  const { api, dir, root, put, file } = await editor(t);
  for (const route of ['backups', 'profiles', 'box4/extra', 'backups/read?name=missing']) {
    const match = await api(route, undefined, { 'X-SB-WorkDir': dir });
    assert.deepEqual([match.status, match.workDir], [route.includes('missing') ? 404 : 200, dir]);
  }
  for (const route of ['backups', 'backups/read?name=a', 'profiles', 'box4/extra', 'fs/read?rel=config.json',
    'env?probe=identity', 'logs']) {
    const stale = await api(route, undefined, { 'X-SB-WorkDir': root });
    assert.deepEqual([stale.status, stale.code, stale.workDir], [409, 'WORKSPACE_MISMATCH', dir]);
  }
  const stale = await api('profiles/save', { name: 'unused', content: '{}', expectedWorkDir: root });
  assert.deepEqual([stale.status, stale.code, stale.workDir], [409, 'WORKSPACE_MISMATCH', dir]);
  const write = await api('fs/write', { rel: 'config.json', content: '{"v":1}' });
  await api('profiles/save', { name: 'first', content: '{}' });
  for (const route of ['backups', 'backups/read?name=' + write.backupName, 'profiles']) {
    const response = await api(route);
    assert.deepEqual([response.status, response.workDir], [200, dir]);
  }
  fs.unlinkSync(file('scripts/tproxy.conf'));
  assert.equal((await api('box4/extra')).workDir, dir);
  put('scripts/tproxy.conf', Buffer.from([0xff]));
  const broken = await api('box4/extra');
  assert.deepEqual([broken.status, broken.workDir], [422, dir]);
  for (const route of ['profiles', 'box4/extra']) {
    const badMethod = await api(route, {});
    assert.deepEqual([badMethod.status, badMethod.workDir], [405, dir]);
  }
  put('目录/config.json', '{}');
  const next = file('目录');
  await api('env/workdir', { workDir: next });
  const encoded = await api('profiles', undefined, { 'X-SB-WorkDir': encodeURIComponent(next) });
  assert.deepEqual([encoded.status, encoded.workDir], [200, next]);
});

test('AS3B-07 concurrent createOnly saves publish once and ordinary saves retain backups', async t => {
  const { api, read, dir } = await editor(t);
  const save = n => api('profiles/save', { name: 'test.json', content: JSON.stringify({ n }), createOnly: true });
  const results = await Promise.all([save(0), save(1)]);
  const index = results.findIndex(r => r.status === 200);
  assert.ok(index >= 0);
  const loser = results[1 - index];
  assert.deepEqual([loser.status, loser.code, loser.workDir], [409, 'PROFILE_EXISTS', dir]);
  const winner = JSON.stringify({ n: index });
  assert.equal(read('sing-box/.editor-profiles/test.json'), winner);
  assert.deepEqual((await api('backups')).backups, []);
  const update = await api('profiles/save', { name: 'test', content: '{}' });
  assert.equal(read('sing-box/.editor-backups/' + update.backupName), winner);
});

test('AS3B-07 an external creator between sync and publication wins without residue', async t => {
  const { api, file, read } = await editor(t);
  const link = fs.linkSync;
  fs.linkSync = (src, dst) => {
    fs.writeFileSync(dst, '{"external":true}', { flag: 'wx' });
    return link(src, dst);
  };
  try {
    const response = await api('profiles/save', { name: 'race', content: '{}', createOnly: true });
    assert.deepEqual([response.status, response.code], [409, 'PROFILE_EXISTS']);
  } finally { fs.linkSync = link; }
  assert.equal(read('sing-box/.editor-profiles/race.json'), '{"external":true}');
  assert.deepEqual(fs.readdirSync(file('sing-box/.editor-profiles')), ['race.json']);
});

test('AS3B-07 malformed createOnly flags cannot silently downgrade to overwrite', async t => {
  const { api, put, read } = await editor(t);
  put('sing-box/.editor-profiles/keep.json', '{"old":true}');
  for (const flag of ['true', 1, null, {}]) {
    const response = await api('profiles/save', { name: 'keep', content: '{}', createOnly: flag });
    assert.equal(response.status, 400);
  }
  assert.equal(read('sing-box/.editor-profiles/keep.json'), '{"old":true}');
  assert.deepEqual((await api('backups')).backups, []);
});

test('AS3B-07 volumes without hard links still reject concurrent creation and clean failed copies', async t => {
  const { api, file, read } = await editor(t);
  const link = fs.linkSync, sync = fs.fsyncSync;
  let race = false, fail = false;
  fs.linkSync = (_, dst) => {
    if (race) fs.writeFileSync(dst, '{"external":1}', { flag: 'wx' });
    if (fail) fs.fsyncSync = () => { throw new Error('injected'); };
    throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
  };
  const create = name => api('profiles/save', { name, content: '{}', createOnly: true });
  try {
    assert.equal((await create('new')).status, 200);
    race = true;
    const result = await create('race');
    assert.deepEqual([result.status, result.code], [409, 'PROFILE_EXISTS']);
    race = false;
    fail = true;
    assert.equal((await create('failed')).status, 500);
  } finally { fs.linkSync = link; fs.fsyncSync = sync; }
  assert.equal(read('sing-box/.editor-profiles/new.json'), '{}');
  assert.equal(read('sing-box/.editor-profiles/race.json'), '{"external":1}');
  assert.deepEqual(fs.readdirSync(file('sing-box/.editor-profiles')).sort(), ['new.json', 'race.json']);
});

test('A3 auto logs and explicit logs never follow directory links, including Windows junctions', async t => {
  const { file, put, api } = await editor(t);
  put('outside/foreign.log', 'outside');
  fs.symlinkSync(file('outside'), file('sing-box/log'), 'junction');
  put('sing-box/sing-box.log', 'local');
  const auto = await api('logs');
  assert.deepEqual([auto.available, auto.content], [['sing-box.log'], 'local']);
  for (const rel of ['log/foreign.log', './log/foreign.log', 'log\\foreign.log', '../outside/foreign.log']) {
    assert.equal((await api('logs?rel=' + encodeURIComponent(rel))).status, 400);
  }
  fs.unlinkSync(file('sing-box/log'));
  put('sing-box/log/good.log', 'ok');
  assert.equal((await api('logs?rel=log/good.log')).content, 'ok');
  fs.unlinkSync(file('sing-box/sing-box.log'));
  for (const name of ['sing-box.log', 'log/linked.log']) {
    const link = file('sing-box/' + name);
    try { fs.symlinkSync(file('outside/foreign.log'), link, 'file'); }
    catch (e) {
      if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
      fs.symlinkSync(file('outside'), link, 'junction');
    }
    assert.deepEqual((await api('logs')).available, ['log/good.log']);
    assert.equal((await api('logs?rel=' + name)).status, 400);
  }
});

test('A4 rejects raw invalid UTF-8 and escaped lone surrogates, preserves U+FFFD and valid pairs', async t => {
  const { api, base, read } = await editor(t);
  const rel = 'config.json';
  const raw = Buffer.concat([Buffer.from('{"rel":"config.json","content":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  const invalid = await fetch(base + '/api/fs/write', { method: 'POST', body: raw });
  assert.equal(invalid.status, 400);
  await invalid.text();
  for (const patch of [{ content: 'x\ud800' }, { content: '\udfff' }, { a: ['\ud800'] }, { '\udfff': true }]) {
    assert.equal((await api('fs/write', { rel, content: 'wrong', ...patch })).status, 400);
  }
  assert.equal(read('sing-box/config.json'), '{}');
  const content = '\uFFFD\ud83d\ude42';
  assert.equal((await api('fs/write', { rel, content })).status, 200);
  assert.equal((await api('fs/read?rel=config.json')).content, content);
});

test('A4 strict file and backup reads retain origin on 422 and preserve valid replacement characters', async t => {
  const { api, dir, put } = await editor(t);
  for (const [route, file] of [['fs/read?rel=data', 'data'], ['backups/read?name=data', '.editor-backups/data']]) {
    put('sing-box/' + file, Buffer.from([0xe2, 0x82]));
    const bad = await api(route);
    assert.deepEqual([bad.status, bad.workDir, bad.content], [422, dir, undefined]);
    put('sing-box/' + file, '\uFFFD');
    assert.equal((await api(route)).content, '\uFFFD');
  }
});

test('P2 oversized originals and failed backup sync preserve source and earlier backups', async t => {
  const { api, file, put, read } = await editor(t);
  const save = () => api('fs/write', { rel: 'config.json', content: '{"x":1}' });
  const target = file('sing-box/config.json');
  fs.truncateSync(target, MAX_BYTES + 1);
  assert.equal((await save()).status, 413);
  assert.equal(fs.statSync(target).size, MAX_BYTES + 1);
  assert.equal(fs.existsSync(file('sing-box/.editor-backups')), false);
  put('sing-box/config.json', '{}');
  put('sing-box/.editor-backups/old.bak', 'old');
  const sync = fs.fsyncSync;
  fs.fsyncSync = () => { throw new Error('sync failed'); };
  try { assert.equal((await save()).status, 500); } finally { fs.fsyncSync = sync; }
  assert.equal(read('sing-box/config.json'), '{}');
  assert.deepEqual(fs.readdirSync(file('sing-box/.editor-backups')), ['old.bak']);
  assert.equal(read('sing-box/.editor-backups/old.bak'), 'old');
});
