import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './w3Core.mjs';

const { checkedRead, WorkspaceMismatch, readCompanionFiles, analyzeConfig, parseJsonc, findDuplicateJsoncKeys,
  patchJsonc, patchJsoncMany, insertJsoncArrayItem, removeJsoncArrayItem, moveJsoncArrayItem } = core;

test('A2 strict first read rejects absent origins including the Go and Node HTTP response shape', async () => {
  const body = { content: '{}', bytes: 2, mtime: 42 };
  const read = result => Promise.resolve({ ...body, ...result });
  const strict = { requireOrigin: true };
  for (const workDir of [undefined, '', null, '/Box']) {
    await assert.rejects(checkedRead(read({ workDir }), '/box', strict), WorkspaceMismatch);
  }
  await assert.rejects(checkedRead(read(), '/box', strict), WorkspaceMismatch);
  await assert.rejects(checkedRead(Promise.resolve(null), '/box', strict), WorkspaceMismatch);
  await assert.rejects(checkedRead(read(), '/box', false, true), WorkspaceMismatch);
  await assert.rejects(checkedRead(read({ rel: 'config.json' }), '/box'), WorkspaceMismatch);
  assert.deepEqual(await checkedRead(read({ workDir: 'c:/box/./' }), 'C:\\Box', strict),
    { ...body, workDir: 'c:/box/./' });
});

test('A2 a 404 needs a verified origin before creation and a retry cannot clear a mismatch by omission', async () => {
  const missing = workDir => Object.assign(new Error('missing'), { status: 404, workDir });
  for (const options of [false, { requireOrigin: true }, true]) {
    await assert.rejects(checkedRead(Promise.reject(missing()), '/box', options), WorkspaceMismatch);
    const local = missing('/box');
    await assert.rejects(checkedRead(Promise.reject(local), '/box', options), error => error === local);
  }
  const read = () => checkedRead(Promise.reject(missing()), '/box', { requireOrigin: true });
  const raw = '{"providers":[{"tag":"p","path":"p.json"}]}';
  await assert.rejects(readCompanionFiles({ readFile: read }, raw), WorkspaceMismatch);
  await assert.rejects(checkedRead(Promise.resolve({ content: '{}' }), '/box', true), WorkspaceMismatch);
});

test('A2 KSU and offline local reads retain their previous success and ENOENT behavior', async () => {
  const body = { content: '{}', bytes: 2, mtime: 42 };
  for (const dir of ['offline', '/data/adb/box/sing-box']) {
    assert.equal(await checkedRead(Promise.resolve(body), dir), body);
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    await assert.rejects(checkedRead(Promise.reject(missing), dir), e => e === missing);
  }
});

test('P2-12 duplicate batch/local rule-set tags never start competing reads or choose a path', async () => {
  const local = (tag, path) => ({ type: 'local', format: 'source', tag, path });
  const calls = [];
  const bridge = { readFile: async path => { calls.push(path); return { content: '{"rules":[]}' }; } };
  const rules = [local(['dup', 'ok'], './{tag}.json'), local('dup', 'other.json'), local('mixed', 'a.json'),
    { type: 'remote', tag: 'mixed' }];
  for (const rule_set of [rules, [...rules].reverse()]) {
    calls.length = 0;
    const { localRuleSets, localRuleSetMeta } = await readCompanionFiles(bridge, JSON.stringify({ route: { rule_set } }));
    assert.deepEqual(calls, ['ok.json']);
    assert.deepEqual(Object.keys(localRuleSets), ['ok']);
    for (const tag of ['dup', 'mixed']) {
      assert.equal(localRuleSetMeta[tag].status, 'read_error');
      assert.match(localRuleSetMeta[tag].error, /重复/);
      assert.equal(localRuleSetMeta[tag].relPath, '');
    }
  }
});

test('B2-4 AST paths distinguish array siblings, escapes, comments and repeated keys', () => {
  const raw = String.raw`{"a":[{"x":1, /* "x":2 */ "\u0078":3,"x":4,},{"x":5}], "b":{"x":6}}`;
  const firstOffset = raw.indexOf('"x"');
  assert.deepEqual(findDuplicateJsoncKeys(raw), [
    { path: ['a', 0, 'x'], firstOffset, offset: raw.indexOf('"\\u0078"') },
    { path: ['a', 0, 'x'], firstOffset, offset: raw.indexOf('"x":4') }
  ]);
  const issues = analyzeConfig(raw).issues.filter(i => i.id.startsWith('dup-jsonc-key-'));
  assert.equal(issues.length, 2);
  assert.ok(issues.every(i => i.severity === 'error' && i.detail.includes('源码')));
  assert.equal(findDuplicateJsoncKeys('{"__proto__":1,"__proto__":2}').length, 1);
});

test('B2-4 ambiguous edits and batches are refused, independent branches keep their source', () => {
  const raw = '{"a":{"x":[1,2],"x":[3,4]},/*keep*/"b":0}';
  for (const path of [[], ['a'], ['a', 'x'], ['a', 'x', 0], ['a', 'x', 2]]) {
    for (const value of [undefined, 7]) assert.equal(patchJsonc(raw, path, value), raw);
  }
  assert.equal(insertJsoncArrayItem(raw, ['a', 'x'], 0, 7), raw);
  assert.equal(removeJsoncArrayItem(raw, ['a', 'x'], 0), raw);
  assert.equal(moveJsoncArrayItem(raw, ['a', 'x'], 0, 1), raw);
  assert.equal(patchJsoncMany(raw, [{ path: ['b'], value: 1 }, { path: ['a', 'x'], value: [] }]), raw);
  assert.equal(patchJsonc(raw, ['b'], 1), raw.replace('"b":0', '"b":1'));
});

test('P2-03 12000 nested arrays and objects fail safely across parse, analyze and edit', () => {
  for (const text of ['['.repeat(12000) + '0' + ']'.repeat(12000), '{"a":'.repeat(12000) + '0' + '}'.repeat(12000)]) {
    assert.equal(parseJsonc(text).data, null);
    assert.match(analyzeConfig(text).syntaxErrors[0].message, /嵌套/);
    assert.deepEqual(findDuplicateJsoncKeys(text), []);
    assert.equal(patchJsonc(text, ['a'], 1), text);
    assert.equal(insertJsoncArrayItem(text, [], 0, 1), text);
    assert.equal(removeJsoncArrayItem(text, [], 0), text);
    assert.equal(moveJsoncArrayItem(text, [], 0, 1), text);
  }
  const raw = '/*' + '['.repeat(12000) + '*/' + JSON.stringify({ s: '{'.repeat(12000) });
  assert.equal(parseJsonc(raw).errors.length, 0);
  assert.equal(parseJsonc(patchJsonc(raw, ['s'], 'ok')).data.s, 'ok');
});

test('P2-03 depth limits also apply to new values, new paths and whole batches before any edits', () => {
  let deep = {};
  for (let i = 0; i < 12000; i++) deep = [deep];
  assert.equal(patchJsonc('{}', ['a'], deep), '{}');
  assert.equal(patchJsonc('{}', [], deep), '{}');
  assert.equal(insertJsoncArrayItem('[]', [], 0, deep), '[]');
  assert.equal(patchJsoncMany('{}', [{ path: ['ok'], value: 1 }, { path: ['a'], value: deep }]), '{}');
  const path = Array(256).fill('a');
  assert.equal(patchJsonc('{}', path, {}), '{}');
  const limit = patchJsonc('{}', path, 1);
  assert.notEqual(limit, '{}');
  assert.equal(parseJsonc(limit).errors.length, 0);
  assert.equal(patchJsonc(limit, path, []), limit);
});
