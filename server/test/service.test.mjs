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
    if (typeof failure === 'function') {
      const stdout = failure(file, args, opts);
      if (stdout) return { stdout, stderr: '' };
    } else if (failure && [file, ...args].join(' ').includes(failure)) throw new Error('injected');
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

test('P2 identity is exactly four fields without a version command or CIM scan', async t => {
  const { base, dir, calls, read } = await serviceFixture(t, 'win32');
  const res = await fetch(base + '/api/env?probe=identity');
  assert.deepEqual(await res.json(), {
    workDir: dir, version: 'v' + JSON.parse(read('package.json')).version, adapter: 'http', backend: 'node-portable'
  });
  assert.equal(calls.length, 0);
});

test('AS9-07 invalid UTF-8 or a byte change during pre-check never stops a service', async t => {
  const original = Buffer.from('/*\uFFFD*/ {"v":1}\n');
  let inspected;
  const w = await serviceFixture(t, 'win32', (_, args) => {
    if (args[0] === 'check') {
      inspected = fs.readFileSync(args[args.indexOf('-c') + 1]);
      w.put('sing-box/config.json', Buffer.concat([Buffer.from('/*'), Buffer.from([0xff]), Buffer.from('*/ {"v":1}\n')]));
    }
  });
  for (const action of ['start', 'restart']) {
    w.put('sing-box/config.json', Buffer.from([0xff]));
    assert.equal((await w.control(action)).ok, false);
    assert.equal(w.calls.length, 0);
    w.put('sing-box/config.json', original);
    assert.equal((await w.control(action)).ok, false);
    assert.deepEqual(inspected, original);
    assert.deepEqual(w.calls.map(c => c.args[0]), ['check']);
    w.calls.length = 0;
  }
});

test('AS9-07 byte-only edits during check abort restart even when normalized text is identical', async t => {
  const w = await serviceFixture(t, 'win32', (_, args) => {
    if (args[0] === 'check') w.put('sing-box/config.json', '{}\n');
  });
  w.put('sing-box/config.json', '\uFEFF{}\r\n');
  assert.equal((await w.control('restart')).ok, false);
  assert.deepEqual(w.calls.map(c => c.args[0]), ['check']);
});

test('AS9-07 the pre-check gets the original BOM and line endings before a valid launch', async t => {
  let checked;
  const w = await serviceFixture(t, 'win32', (_, args) => {
    if (args[0] === 'check') checked = fs.readFileSync(args[args.indexOf('-c') + 1]);
  });
  const content = Buffer.from('\uFEFF{\r\n"x":"\uFFFD"\r\n}\r\n');
  w.put('sing-box/config.json', content);
  w.put('sing-box/sing-box.start.vbs', 'fixture');
  assert.equal((await w.control('start')).ok, true);
  assert.deepEqual(checked, content);
  assert.equal(w.calls.at(-1).file, 'wscript.exe');
});

test('AS2-P2-04 commit failure rolls back earlier files and re-enables both proxy scripts', async t => {
  const w = await serviceFixture(t, 'linux');
  const original = Buffer.from('\uFEFFPROXY_MODE=1\r\n');
  w.put('scripts/tproxy.conf', original);
  w.put('scripts/box.config', 'BLOCK_QUIC=0\n');
  w.put('scripts/box.iptables', 'fixture');
  const rename = fs.renameSync;
  fs.renameSync = (src, dst) => {
    if (dst === w.file('scripts/box.config')) throw new Error('injected commit failure');
    return rename(src, dst);
  };
  try {
    const result = await w.api('box4/update', { PROXY_MODE: 3, BLOCK_QUIC: true });
    assert.equal(result.status, 500);
  } finally { fs.renameSync = rename; }
  assert.deepEqual(w.calls.map(c => c.args[1]), ['stop', 'disable', 'start', 'enable']);
  assert.deepEqual(fs.readFileSync(w.file('scripts/tproxy.conf')), original);
  assert.equal(w.read('scripts/box.config'), 'BLOCK_QUIC=0\n');
  assert.ok(fs.readdirSync(w.file('scripts')).every(f => !f.startsWith('.write.')));
});

test('A8 AS9-05 production process filter rejects soft hyphens, ambiguous configs, duplicate matches and changed PID', async t => {
  const windows = process.platform === 'win32';
  const { calls, control, file } = await serviceFixture(t, 'win32');
  const target = 'configs/second name.json';
  await control('stop', target);
  const { args, opts } = calls[0];
  const script = args.at(-1);
  assert.equal(opts.env.SB_EDIT_CONFIG, file('sing-box/' + target));
  assert.match(script, /StringComparison\]::OrdinalIgnoreCase/);
  assert.doesNotMatch(script, / -ne /);
  assert.ok(script.indexOf('$candidates.Count -gt 1') < script.indexOf('Stop-Process'));
  if (windows) {
    const fixture = fs.readFileSync(new URL('process-fixture.ps1', import.meta.url), 'utf8');
    const command = 'function Invoke-Filter {\n' + script + '\n}\n' + fixture;
    const result = execFileSync('powershell.exe', [...args.slice(0, -1), command], { ...opts, encoding: 'utf8' });
    assert.equal(result.trim(), 'PASS');
  }
});

test('AS5-02 normal stop removes only exact NRPT after workspace recheck, recovery uses selected TUN', async t => {
  const windows = process.platform === 'win32';
  const { control, calls, put, file } = await serviceFixture(t, 'win32');
  const fixture = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
  put('sing-box/config.json', '{"inbounds":[{"type":"tun","address":"192.0.2.1/24"}]}');
  put('sing-box/configs/other.json', fixture('nrpt-config.jsonc'));
  for (const action of ['stop', 'recover']) {
    calls.length = 0;
    assert.equal((await control(action, 'configs/other.json')).ok, true);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].opts.env.SB_EDIT_CONFIG, file('sing-box/configs/other.json'));
    assert.equal(calls[1].opts.env.SB_EDIT_CONFIG, '');
    assert.equal(calls[1].opts.env.SB_EDIT_STOP, '0');
    const { args, opts } = calls.at(-1);
    const script = args.at(-1);
    assert.match(script, /Clear-DnsClientCache$/);
    assert.ok(!opts.env.SB_EDIT_TUN.includes('192.0.2.1'));
    if (action === 'stop') assert.equal(opts.env.SB_EDIT_TUN, '');
    else assert.ok(opts.env.SB_EDIT_TUN.includes('10.8.0.1/24'));
    if (windows) {
      const out = execFileSync('powershell.exe', [...args.slice(0, -1), fixture('nrpt-fixture.ps1') + '\n' + script],
        { ...opts, encoding: 'utf8' });
      assert.deepEqual(out.trim().split(/\s+/), action === 'stop' ? ['exact'] : ['exact', 'dual', 'v4', 'v6']);
    }
  }
});

test('AS9-02 no NRPT cleanup on invalid path, failed stop, unknown status or surviving core', async t => {
  let state = 'stop failure';
  const { control, calls } = await serviceFixture(t, 'win32', (_, args, opts) => {
    if (opts.env.SB_EDIT_STOP === '1' && state === 'stop failure') throw new Error('no owner');
    if (opts.env.SB_EDIT_STOP === '0') return state;
  });
  assert.equal((await control('recover', '../other.json')).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await control('recover')).ok, false);
  assert.equal(calls.length, 1);
  state = 'unconfirmed';
  assert.equal((await control('recover')).ok, false);
  state = 'True';
  assert.equal((await control('recover')).ok, false);
  assert.equal((await control('stop')).running, true);
  assert.ok(!calls.some(c => c.args.at(-1).includes('Clear-DnsClientCache')));
});
