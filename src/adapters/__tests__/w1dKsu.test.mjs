import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, kernel, replaceGlobal } from './w1dFixture.mjs';

const m = fixture();
const cache = '{"outbounds":[{"type":"socks","tag":"S","server":"test.invalid","server_port":80}]}';
const cfg = JSON.stringify({ route: { rule_set: [
  { type: 'local', format: 'source', tag: ['A', 'B'], path: './source/{tag}.json' }
] } });
const encoded = s => Buffer.from(s).toString('base64');
function subscription(t, failCopy = false) {
  const { b, writes } = kernel(t, cmd => {
    if (cmd.includes('NO_CURL')) return [0, encoded(cache)];
    if (cmd.includes('cp ') && failCopy) return [5];
  });
  b.listConfigFiles = async () => ['config.json'];
  b.readAbsFile = async path => {
    if (path.endsWith('/config.json')) return cfg;
    if (path.endsWith('/P.json')) return cache;
    if (path.endsWith('/local.json')) return '{"rules":[]}';
    return null;
  };
  const fetch = savePath => b.fetchSubscription({ url: 'https:' + '//test.invalid', savePath });
  return { b, writes, fetch };
}

test('B-P0-06 subscription may not replace main, secondary config or managed files', async t => {
  const { fetch, writes } = subscription(t);
  for (const path of ['config.json', '././config.json', 'configs/a.jsonc', '.editor-profiles/A.json']) {
    assert.equal((await fetch(path)).ok, false);
  }
  assert.equal(writes(), 0);
});

test('D-P0-01 normalize local rule paths and protect unknown targets', async t => {
  const { fetch, writes } = subscription(t);
  for (const path of ['source//./A.json', 'source\\B.json', 'source/local.json']) {
    assert.equal((await fetch(path)).ok, false);
  }
  assert.equal(writes(), 0);
  assert((await fetch('source/P.json')).ok);
  assert.equal(writes(), 1);
});

test('D-P0-01 cache copy failure stops subscription overwrite', async t => {
  const { fetch, writes } = subscription(t, true);
  const r = await fetch('source/P.json');
  assert(!r.ok && /备份/.test(r.error));
  assert.equal(writes(), 0);
});

test('D-P0-03 B-P1-37 backup error stops write before cleanup', async t => {
  const { b, writes, calls } = kernel(t, cmd => cmd.includes('cp ') ? [44] : []);
  await assert.rejects(b.writeFile('config.json', '{}'), /备份/);
  assert.equal(writes(), 0);
  assert(!calls.some(cmd => cmd.includes('tail -n +31')));
});

test('D-P1-03 two saves at identical clock time produce distinct snapshots, none on create', async t => {
  const Now = Date;
  replaceGlobal(t, 'Date', class extends Now { constructor() { super(1_700_000_000_123); } });
  const { b } = kernel(t, cmd => cmd.includes('cp ') && cmd.includes('new.json') ? [0, 'MISSING'] : []);
  const a = await b.writeFile('a.json', '{}');
  const c = await b.writeFile('a.json', '{}');
  assert.notEqual(a.backupName, c.backupName);
  assert.match(a.backupName, /123-\d+\.bak$/);
  assert.equal((await b.writeFile('new.json', '{}')).backupName, null);
});

test('D-P0-02 B-P1-39 conflict checks precede non-clobbering KSU rename', async t => {
  const { b, calls } = kernel(t, cmd => cmd.includes('exit 17') ? [17] : []);
  await assert.rejects(b.renameProfile('A', 'B.json'), /已存在/);
  assert(!calls.some(cmd => cmd.includes('mv -f')));
});

test('D-P1-04 failed delete rejects the caller promise', async t => {
  const { b } = kernel(t, () => [5]);
  await assert.rejects(b.deleteProfile('A'));
});

test('D-P0-02 normalized self rename checks existence without attempting a move', async t => {
  const { b, calls } = kernel(t);
  assert((await b.renameProfile('A', ' A.json ')).ok);
  assert(calls.some(cmd => cmd.includes('-f ') && cmd.includes('A.json')));
  assert(!calls.some(cmd => cmd.includes('mv ')));
});

test('D-P1-07 empty mode cannot silently change proxy mode to zero', () => {
  for (const bad of ['', '  ', null, false]) assert.throws(() => m.validateBox4Setting('PROXY_MODE', bad));
});

test('D-P0-05 activation normalizes blank KSU target before writing', async t => {
  const { b } = kernel(t);
  let target;
  b.readAbsFile = async () => '{}';
  b.checkConfig = async () => ({ ok: true, output: 'ok' });
  b.writeFile = async rel => { target = rel; return { ok: true, rel }; };
  assert((await b.activateProfile('A', '  ')).ok);
  assert.equal(target, 'config.json');
});

test('D-P0-05 KSU invalid profile, missing kernel and failed kernel', async t => {
  const { b, writes } = kernel(t);
  await assert.rejects(b.saveProfile('A', '['));
  b.readAbsFile = async () => '[]';
  const force = { forceSkipCheck: true };
  assert(!(await b.activateProfile('A', undefined, force)).ok);
  b.readAbsFile = async () => '{"log":{},}';
  b.checkConfig = async () => ({ ok: false, skipped: true, output: 'absent' });
  assert((await b.activateProfile('A')).needsConfirm);
  b.checkConfig = async () => ({ ok: false, output: 'invalid' });
  assert(!(await b.activateProfile('A', undefined, force)).ok);
  assert.equal(writes(), 0);
  b.checkConfig = async () => ({ ok: false, skipped: true, output: 'absent' });
  assert((await b.activateProfile('A', undefined, force)).ok);
  assert.equal(writes(), 1);
});

test('B-P0-08 D-P1-09 new workDir resolves custom binary, failed probe retains current state', async t => {
  const { b, calls } = kernel(t, cmd => {
    if (cmd.includes('echo SUB')) return cmd.includes('/bad') ? [1] : [0, 'OK'];
    if (cmd.includes('base64 ')) return cmd.includes('/b/scripts/box.config') ? [0, encoded('bin_name=custom-core')] : [44];
    if (cmd.includes('echo 2') || cmd.includes('pidof')) return [0, '1'];
  });
  await b.setWorkDir('/a/sing-box');
  await b.setWorkDir('/b');
  const env = await b.getEnv();
  assert.equal(env.binPath, '/b/bin/custom-core');
  assert.equal(env.box4.binName, 'custom-core');
  assert(calls.some(c => c.includes("pidof 'custom-core'")));
  await assert.rejects(b.setWorkDir('/bad'));
  assert.equal(b.workDir, '/b');
  await assert.rejects(b.writeFile('config.json', '{}', { expectedWorkDir: '/a/sing-box' }));
});

test('D-P1-06 KSU excludes tooling, hidden and backup files', async t => {
  const { b } = kernel(t);
  b.listDir = async dir => dir === '.' ? [
    ...['config.json', 'config.json.bak', 'package.json', '.hidden.json', 'tsconfig.json'].map(name => ({ name, type: 'file' })),
    { name: 'confdir', type: 'directory' }
  ] : [{ name: 'a.jsonc', type: 'file' }];
  assert.deepEqual(await b.listConfigFiles(), ['config.json', 'confdir/a.jsonc']);
});

test('B-P1-35 multiline assignment replacement and effective duplicate', () => {
  const old = "export BYPASS_APPS_LIST='org.a\norg.b' # note\nPROXY_MODE=0\nPROXY_MODE=1\n";
  const next = m.replaceShellKVLine(m.replaceShellKVLine(old, 'BYPASS_APPS_LIST', 'org.c'), 'PROXY_MODE', 2);
  assert(!next.includes('org.b'));
  assert(next.includes('# note'));
  assert.equal(m.parseShellKeyValues(next).PROXY_MODE, '2');
  assert.throws(() => m.replaceShellKVLine("BYPASS_APPS_LIST='oops", 'BLOCK_QUIC', true));
});

test('B-P1-36 CGNAT scalar, repetition, array, comments', () => {
  const raw = "BYPASS_IPV4=100.0.0.0/8\nBYPASS_IPv4_LIST='100.0.0.0/8\n100.0.0.0/8'\n" +
    "intranet=(\n '100.0.0.0/8' 192.0.2.0/24 # 100.0.0.0/8\n)\n";
  const next = m.rewriteBox4CgnatText(raw);
  assert.match(next, /^BYPASS_IPV4="100\.0\.0\.0\/10 100\.128\.0\.0\/9"/);
  assert(next.includes("'100.0.0.0/10' '100.128.0.0/9' 192.0.2.0/24 # 100.0.0.0/8"));
  assert.equal(next.match(/100\.128/g).length, 4);
  assert.equal(m.rewriteBox4CgnatText(next), next);
});

function box(t, execute) {
  kernel(t, execute);
  const files = { 'tproxy.conf': 'PROXY_MODE=0\nBLOCK_QUIC=true\nAPP_PROXY_ENABLE=yes\n',
    'box.config': "BYPASS_IPV4='100.0.0.0/8'\n" };
  const ctx = {
    boxRoot: '/b', readAbsFile: async p => files[p.split('/').pop()] ?? null,
    async writeAbsFileAtomic(path, data) {
      await new Promise(resolve => setTimeout(resolve, 3));
      files[path.split('/').pop()] = data;
    }
  };
  return { files, ctx };
}

test('D-P1-07 switches and application names match shell conventions', async t => {
  const { ctx } = box(t);
  const extra = await m.ksuGetBox4Extra(ctx);
  assert(extra.blockQuic && extra.appProxyEnable);
  assert.equal(m.validateBox4Setting('BLOCK_QUIC', 'true'), '1');
  assert.equal(m.validateBox4Setting('PROXY_APPS_LIST', 'pkg:worker'), "'pkg:worker'");
  assert.throws(() => m.validateBox4Setting('PROXY_APPS_LIST', 'pkg,other'));
});

test('B-P1-36 bypass values in second file are not masked by tproxy.conf', async t => {
  const { ctx, files } = box(t);
  assert((await m.ksuGetBox4Extra(ctx)).hasTailscaleCgnatIssue);
  assert((await m.ksuFixBox4Cgnat(ctx)).ok);
  assert(files['box.config'].includes('100.128.0.0/9'));
});

test('B-P1-37 Box4 backup failure prevents settings and range changes', async t => {
  const { ctx, files } = box(t, cmd => cmd.includes('cp ') ? [5] : []);
  const before = { ...files };
  assert(!(await m.ksuUpdateBox4Settings(ctx, { PROXY_MODE: 2 })).ok);
  assert(!(await m.ksuFixBox4Cgnat(ctx)).ok);
  assert.deepEqual(files, before);
});

test('D-P1-08 failed chain cleanup never commits Core mode', async t => {
  const { ctx, files } = box(t, cmd => cmd.includes('box.tproxy') ? [1] : []);
  assert(!(await m.ksuUpdateBox4Settings(ctx, { PROXY_MODE: 3 })).ok);
  assert(files['tproxy.conf'].includes('PROXY_MODE=0'));
});

test('B-P1-38 concurrent settings and range edits share a transaction queue', async t => {
  const { files, ctx } = box(t);
  files['tproxy.conf'] += files['box.config'];
  const results = await Promise.all([
    m.ksuUpdateBox4Settings(ctx, { PROXY_MODE: 2 }),
    m.ksuFixBox4Cgnat(ctx),
    m.ksuUpdateBox4Settings(ctx, { BLOCK_QUIC: false })
  ]);
  assert(results.every(r => r.ok));
  const text = files['tproxy.conf'];
  assert(text.includes('PROXY_MODE=2') && text.includes('BLOCK_QUIC=0') && text.includes('100.128.0.0/9'));
});
