import test from 'node:test';
import assert from 'node:assert/strict';
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { editor } from './fixtures.mjs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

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
  const { control, calls } = await serviceFixture(t, 'win32');
  const r = await control('start');
  const spawn = calls.at(-1);
  assert.ok(spawn.listeners > 0);
  assert.equal(spawn.unref, false);
  assert.equal(r.ok, false);
});

test('VBS starts in batch mode, waits up to 35 seconds and propagates failure', async t => {
  const { control, calls, put, file } = await serviceFixture(t, 'win32', 'wscript.exe');
  const script = 'sing-box/sing-box.start.vbs';
  put(script, 'fixture');
  assert.equal((await control('start')).ok, false);
  const launch = calls.at(-1);
  assert.equal(launch.file, 'wscript.exe');
  assert.deepEqual(launch.args, ['//B', file(script)]);
  assert.equal(launch.opts.timeout, 35000);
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

test('A-18 recover protects unowned NRPT policies with and without TUN', async t => {
  const windows = process.platform === 'win32';
  const fixture = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
  const config = fixture('nrpt-config.jsonc');
  const { control, calls, put, dir } = await serviceFixture(t, 'win32');
  for (const [text, wanted] of [[config, ['exact', 'dual', 'v4', 'v6']], ['{}', ['exact']], [config + '!', ['exact']]]) {
    put('sing-box/config.json', text);
    assert.equal((await control('emergency-recover')).ok, true);
    const { args, opts } = calls.at(-1);
    const script = args.at(-1);
    assert.match(script, /Comment -ceq \$owner/);
    assert.doesNotMatch(script, /-like/);
    assert.equal(opts.env.SB_EDIT_DIR, dir);
    assert.equal(opts.env.SB_EDIT_TUN.includes('10.8.0.1/24'), text === config);
    if (windows) {
      const output = execFileSync('powershell.exe', [...args.slice(0, -1), fixture('nrpt-fixture.ps1') + '\n' + script],
        { ...opts, encoding: 'utf8' });
      assert.deepEqual(output.trim().split(/\s+/), wanted);
    }
  }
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
