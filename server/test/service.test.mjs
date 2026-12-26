import test from 'node:test';
import assert from 'node:assert/strict';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { editor } from './fixtures.mjs';

// 在独立测试进程中拦截所有系统调用。禁止触达真实进程、代理链及 NRPT。
async function serviceFixture(t, platform, failure = '') {
  const original = { execFile: child.execFile, spawn: child.spawn };
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const calls = [];
  const exec = async (file, args, opts) => {
    calls.push({ file, args, opts });
    if (failure && [file, ...args].join(' ').includes(failure)) throw new Error('injected');
    return { stdout: 'False', stderr: '' };
  };
  child.execFile = function () { throw new Error('unexpected execFile'); };
  child.execFile[promisify.custom] = exec;
  child.spawn = (file, args) => {
    const proc = new EventEmitter();
    const record = { file, args, unref: false };
    calls.push(record);
    proc.unref = () => { record.unref = true; };
    queueMicrotask(() => {
      record.listeners = proc.listenerCount('error');
      if (record.listeners) proc.emit('error', new Error('injected'));
    });
    return proc;
  };
  syncBuiltinESMExports();
  Object.defineProperty(process, 'platform', { value: platform });
  t.after(() => {
    Object.assign(child, original);
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', descriptor);
  });
  const w = await editor(t);
  w.put('sing-box/' + (platform === 'win32' ? 'sing-box.exe' : 'sing-box'), 'fixture');
  w.put('scripts/box.service', 'fixture');
  w.put('scripts/box.tproxy', 'fixture');
  return { ...w, calls, control: (action, configFile) => w.api('service', { action, configFile }) };
}

test('A-05 detached asynchronous error observed before success or unref', async t => {
  const { control, calls, put } = await serviceFixture(t, 'win32');
  for (const script of [false, true]) {
    if (script) put('sing-box/sing-box.start.vbs', 'fixture');
    const r = await control('start');
    const spawn = calls.at(-1);
    assert.ok(spawn.listeners > 0);
    assert.equal(spawn.unref, false);
    assert.equal(r.ok, false);
  }
});

test('A-16 failed proxy cleanup preserves mode and uses script cwd', async t => {
  const { api, calls, read, file } = await serviceFixture(t, 'linux', 'box.tproxy');
  const result = await api('box4/update', { PROXY_MODE: 3 });
  assert.equal(result.ok, false);
  assert.equal(calls[0].opts.cwd, file('scripts'));
  assert.equal(read('scripts/tproxy.conf'), 'PROXY_MODE=1\n');
});

test('A-17 stop never kills by image and checks instance ownership', async t => {
  const { control, calls, dir } = await serviceFixture(t, 'win32');
  await control('stop');
  assert.ok(!calls.some(c => c.args.includes('/IM')));
  assert.ok(calls.some(c => c.opts?.env?.SB_EDIT_DIR === dir && c.args.at(-1).includes('CreationDate')));
});

test('A-18 recover protects unowned NRPT policies', async t => {
  const { control, calls } = await serviceFixture(t, 'win32');
  await control('recover');
  const script = calls.find(c => c.args.at(-1).includes('Remove-DnsClientNrptRule')).args.at(-1);
  assert.doesNotMatch(script, /Namespace|-like/);
  assert.match(script, /Comment -eq \$owner/);
});

test('A-19 Unix script refuses non-default config', async t => {
  const { control, put, calls } = await serviceFixture(t, 'linux');
  put('sing-box/other.json', '{}');
  assert.equal((await control('restart', 'other.json')).ok, false);
  assert.equal(calls.length, 0);
});

test('A-20 missing target never stops old service', async t => {
  const { control, calls } = await serviceFixture(t, 'linux');
  assert.equal((await control('restart', 'absent.json')).ok, false);
  assert.equal(calls.length, 0);
});

test('A-21 stop failure aborts restart and reports partial recovery', async t => {
  const { control, calls } = await serviceFixture(t, 'linux', 'box.service stop');
  for (const action of ['restart', 'recover', 'unknown']) assert.equal((await control(action)).ok, false);
  assert.ok(!calls.some(c => c.args.includes('start')));
});

test('D-P1-10 failed check returns 422 with rel', async t => {
  const { api } = await serviceFixture(t, 'win32', 'check');
  const r = await api('fs/write', { rel: 'config.json', content: '{}', checkBeforeWrite: true });
  assert.deepEqual([r.status, r.ok, r.rel, r.check.ok], [422, false, 'config.json', false]);
});
