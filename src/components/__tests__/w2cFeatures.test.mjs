import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let browser, bundle;
before(async () => {
  bundle = buildSync({
    stdin: { resolveDir: root, loader: 'tsx', contents:  `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { FeaturesTab } from './src/components/FeaturesTab';
      import { analyzeConfig } from './src/core/analyzer';
      const root = createRoot(document.getElementById('root'));
      window.start = (initial, extra) => {
        window.calls = [];
        window.messages = [];
        window.refreshes = 0;
        window.reads = 0;
        const bridge = {
          kind: 'http',
          getBox4Extra: async () => {
            window.reads++;
            return structuredClone(extra);
          },
          updateBox4Settings: patch => {
            calls.push(patch);
            return new Promise(resolve => {
              window.finish = (delta, ok = true) => {
                Object.assign(extra, delta);
                resolve({ok});
              };
            });
          }
        };
        function Fixture() {
          const [raw, setRaw] = React.useState(initial);
          const [epoch, setEpoch] = React.useState(0);
          const [box4, setBox4] = React.useState({});
          window.switchWorkspace = () => setEpoch(n => n + 1);
          window.refresh = () => setBox4({});
          window.raw = raw;
          const analysis = analyzeConfig(raw, null);
          window.parsed = analysis.parsed;
          return <FeaturesTab rawConfig={raw} analysis={analysis} bridge={bridge}
            env={{workDir:'fixture',box4}} activeBox4={null} workspaceEpoch={epoch}
            expectedWorkDir="fixture" onNotify={(msg, ok=true) => messages.push({msg, ok})}
            onUpdateConfig={setRaw} onRefreshEnv={async () => { refreshes++; refresh(); }} />;
        }
        root.render(<Fixture />);
      };
    ` }, bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' }
  }).outputFiles[0].text;
  browser = await chromium.launch({ channel: process.env.W2C_CHANNEL || 'msedge', headless: true });
});
after(async () => browser?.close());

async function fixture(t, cfg, extra = { available: false }) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.setContent('<main class="main-content" id="root"></main>');
  for (const name of ['styles', 'styles-ui', 'styles-widgets']) {
    await page.addStyleTag({ content: readFileSync(root + 'src/' + name + '.css', 'utf8') });
  }
  await page.addScriptTag({ content: bundle });
  await page.evaluate(([raw, ex]) => start(raw, ex), [typeof cfg === 'string' ? cfg : JSON.stringify(cfg), extra]);
  await page.locator('.subnav-bar').waitFor();
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const snapshot = page => page.evaluate(() => window.parsed);
const field = (page, name) => page.locator('.field').filter({ has: page.locator('label', { hasText: name }) }).locator('input').first();

test('Box4 submits changed fields only and keeps edits made while saving and refreshing', async t => {
  const p = await fixture(t, {}, {
    available: true, proxyMode: 0, appProxyEnable: true, bypassAppsList: 'app.one\napp.two',
    sources: { PERFORMANCE_MODE: '/fixture/other.conf', PROXY_MODE: '/fixture/tproxy.conf' }
  });
  const mode = p.getByLabel(/劫持模式/);
  const save = button(p, '保存 tproxy.conf 设置');
  const list = p.getByLabel('BYPASS_APPS_LIST', { exact: true });
  await p.getByText('来源 other.conf').waitFor();
  assert.equal(await p.getByLabel('PERFORMANCE_MODE').inputValue(), '');
  assert.equal(await save.isDisabled(), true);
  await mode.selectOption('1');
  await mode.selectOption('0');
  assert.equal(await save.isDisabled(), true);
  await mode.selectOption('3');
  await save.click();
  assert.deepEqual(await p.evaluate(() => calls), [{ PROXY_MODE: 3, expectedWorkDir: 'fixture' }]);
  await list.fill('app.new\napp.more');
  await mode.selectOption('0');
  await p.evaluate(() => finish({ proxyMode: 3 }));
  await p.waitForFunction(() => refreshes === 1 && reads >= 3);
  const previous = await p.evaluate(() => reads);
  await p.evaluate(() => refresh());
  await p.waitForFunction(n => reads > n, previous);
  assert.equal(await mode.inputValue(), '0');
  assert.equal(await list.inputValue(), 'app.new\napp.more');
  await p.getByLabel('PERFORMANCE_MODE').selectOption('0');
  await save.click();
  assert.deepEqual(await p.evaluate(() => calls.at(-1)), {
    expectedWorkDir: 'fixture', PROXY_MODE: 0, PERFORMANCE_MODE: false, BYPASS_APPS_LIST: 'app.new app.more'
  });
  await list.fill('app.later');
  await p.evaluate(() => finish({ proxyMode: 0, perfMode: false, bypassAppsList: 'app.new app.more' }));
  await p.waitForFunction(() => refreshes === 2);
  assert.equal(await list.inputValue(), 'app.later');
  await save.click();
  assert.deepEqual(await p.evaluate(() => calls.at(-1)), { expectedWorkDir: 'fixture', BYPASS_APPS_LIST: 'app.later' });
  await p.evaluate(() => finish({}, false));
  await save.waitFor();
  await p.waitForFunction(() => messages.at(-1)?.ok === false);
  assert.equal(await list.inputValue(), 'app.later');
  await save.click();
  await p.evaluate(() => switchWorkspace());
  await p.waitForFunction(() => document.querySelector('[aria-label=BYPASS_APPS_LIST]')?.value === 'app.new app.more');
  await p.evaluate(() => finish({}));
  assert.equal(await p.evaluate(() => refreshes), 2);
});

test('JSONC rejects duplicate keys and non-finite values, including nested JSON', async t => {
  const p = await fixture(t, { a: false, n: 5 });
  await button(p, 'JSONC 树').click();
  await button(p, '新增键').click();
  const key = p.getByPlaceholder(/键名 \(如/);
  await key.fill(' a ');
  await button(p, '写入').click();
  assert.match(await p.evaluate(() => messages.at(-1).msg), /同名键/);
  await key.fill('value');
  const kind = p.locator('.stat-box select').first();
  await kind.selectOption('number');
  for (const invalid of ['', ' ', '0x10', 'Infinity', 'NaN', '1e400', '01', 'true']) {
    await p.getByPlaceholder('输入值').fill(invalid);
    await button(p, '写入').click();
    assert.deepEqual(await snapshot(p), { a: false, n: 5 });
  }
  await kind.selectOption('json');
  await p.locator('.stat-box input').last().fill('{"a":[1e400]}');
  await button(p, '写入').click();
  assert.deepEqual(await snapshot(p), { a: false, n: 5 });
  await kind.selectOption('number');
  await p.getByPlaceholder('输入值').fill('-1.5e2');
  await button(p, '写入').click();
  assert.equal((await snapshot(p)).value, -150);
  const n = p.getByLabel('n', { exact: true });
  await n.fill('');
  await n.blur();
  assert.equal((await snapshot(p)).n, 5);
  assert.equal(await n.getAttribute('aria-invalid'), 'true');
});

test('an existing special JSONC key cannot be overwritten through the add form', async t => {
  const p = await fixture(t, '{"__proto__": false}');
  await button(p, 'JSONC 树').click();
  await button(p, '新增键').click();
  await p.getByPlaceholder(/键名 \(如/).fill('__proto__');
  await button(p, '写入').click();
  assert.match(await p.evaluate(() => messages.at(-1).msg), /同名键/);
  assert.equal(await p.evaluate(() => raw), '{"__proto__": false}');
});

test('array deletion invalidates descendant forms and dotted keys have independent paths', async t => {
  const p = await fixture(t, { items: [{ tag: 'A' }, { tag: 'B' }], 'x.y': {}, x: { y: {} } });
  await button(p, 'JSONC 树').click();
  await p.getByRole('button', { name: /^items/ }).click();
  const row = p.locator('.json-node > .row-between').filter({ hasText: '[0] (A)' });
  await button(row, '新增键').click();
  await p.getByPlaceholder(/键名 \(如/).fill('mustNotMove');
  await button(row, '删除').click();
  assert.deepEqual((await snapshot(p)).items, [{ tag: 'B' }]);
  assert.equal(await button(p, '写入').count(), 0);
  await p.getByRole('button', { name: /^x\s/ }).click();
  await button(p.locator('.json-node > .row-between').filter({ hasText: 'x.y' }), '新增键').click();
  assert.equal(await button(p, '写入').count(), 1);
});

test('Tailscale changes only intended paths and preserves custom rules, metadata and eBPF state', async t => {
  const cfg = {
    endpoints: [{ type: 'tailscale', tag: 'old', ephemeral: true, hostname: 'home', custom: { a: 1 } }],
    outbounds: [{ type: 'selector', tag: 'group', outbounds: ['old'], default: 'old' }],
    dns: { servers: [{ type: 'tailscale', tag: 'resolver', endpoint: 'old' }],
      rules: [{ server: 'resolver', domain_suffix: ['one.test', 'two.test'] }] },
    route: { final: 'old', rules: [{ outbound: 'old', domain_suffix: ['one.test', 'other.test'] },
      { type: 'logical', rules: [{ outbound: 'old' }] }] },
    ntp: { detour: 'old' }, inbounds: [{ type: 'ebpf', local: { enabled: false, ipv6: true } }]
  };
  const p = await fixture(t, JSON.stringify(cfg).replace('"ephemeral"', '/* keep */"ephemeral"'));
  const tag = field(p, '端点 Tag');
  const apply = button(p, '应用 Tailscale 修改');
  await tag.fill('group');
  await apply.click();
  assert.deepEqual(await snapshot(p), cfg);
  await tag.fill('renamed');
  await apply.click();
  const expected = JSON.parse(JSON.stringify(cfg).replaceAll('"old"', '"renamed"'));
  assert.deepEqual(await snapshot(p), expected);
  assert.ok(await p.evaluate(() => raw.includes('/* keep */')));
  await field(p, '主机名').fill('new-host');
  await apply.click();
  expected.endpoints[0].hostname = 'new-host';
  assert.deepEqual(await snapshot(p), expected);
  await field(p, '追加 MagicDNS').fill('three.test, four.test');
  await apply.click();
  expected.dns.rules[0].domain_suffix.push('three.test', 'four.test');
  expected.route.rules[0].domain_suffix.push('three.test', 'four.test');
  assert.deepEqual(await snapshot(p), expected);
  const block = p.locator('.sub-card').filter({ hasText: 'ebpf-in 绕过排除网段' });
  await block.locator('input').fill('100.64.0.0/10');
  await button(block, '更新').click();
  expected.inbounds[0].local.bypass_exclude = ['100.64.0.0/10'];
  assert.deepEqual(await snapshot(p), expected);
});

test('Tailscale creation still provisions its DNS server and routes', async t => {
  const p = await fixture(t, {});
  await field(p, '追加 MagicDNS').fill('alpha.test, beta.test');
  await button(p, '一键启用 Tailscale').click();
  const cfg = await snapshot(p);
  assert.equal(cfg.dns.servers[0].endpoint, cfg.endpoints[0].tag);
  assert.deepEqual(cfg.dns.rules[0].domain_suffix, ['alpha.test', 'beta.test', 'ts.net']);
  assert.deepEqual(cfg.route.rules[0].domain_suffix, ['alpha.test', 'beta.test']);
  assert.ok(cfg.route.rules.some(r => r.ip_cidr?.includes('100.64.0.0/10')));
});

test('inbound and service fields validate drafts and commit valid values at their original indices', async t => {
  const p = await fixture(t, {
    inbounds: [null, { type: 'mixed', listen_port: 8080 }, { type: 'tun', mtu: 1400 },
      { type: 'ebpf', local: { bypass_port: [53] } }],
    services: [{ type: 'api', listen_port: 9999 }],
    experimental: { debug: { memory_limit: '400MB' }, clash_api: { external_controller: ':9090' } },
    dns: { cache_capacity: 2048 }, ntp: { server_port: 123, interval: '30m0s' }
  });
  const ports = ['0', '-1', '1.5', '65536', 'abc', '1e2'];
  const quick = p.getByLabel('快捷端口');
  for (const invalid of [...ports, '']) {
    await quick.fill(invalid);
    for (const name of ['切为 TPROXY', '切为 REDIRECT']) assert.equal(await button(p, name).isDisabled(), true);
  }
  await quick.fill('1536');
  for (const [label, bad, good, read, expected = good] of [
    ['监听端口', [...ports, ''], '65535', c => c.inbounds[1].listen_port, 65535],
    ['MTU', ports, '1500', c => c.inbounds[2].mtu, 1500],
    ['绕过端口', ['1,0', '53,-1', '53,x', '1,65536', '1,,2', '53,'], '53, 65535', c => c.inbounds[3].local.bypass_port, [53, 65535]],
    ['Clash API 监听地址', ['host', ':0', '127.0.0.1:70000', '[::1]:x'], '[::1]:1', c => c.experimental.clash_api.external_controller],
    ['原生 API 端口', ports, '1', c => c.services[0].listen_port, 1],
    ['内存上限', ['abc', '0MB', '-1GiB', '40', '10XB'], '1GiB', c => c.experimental.debug.memory_limit],
    ['DNS 缓存容量', ['0', '1.5', '-8', 'x', '9007199254740992'], '4096', c => c.dns.cache_capacity, 4096],
    ['NTP 端口', ports, '321', c => c.ntp.server_port, 321],
    ['NTP 同步间隔', ['0s', '-30m', 'abc', '1h!', '100000000h', '30'], '1h30m0s', c => c.ntp.interval]
  ]) {
    const input = p.getByLabel(label, { exact: true });
    const start = await snapshot(p);
    for (const text of bad) {
      await input.fill(text);
      await input.blur();
      assert.equal(await input.getAttribute('aria-invalid'), 'true', label + ' ' + text);
      assert.deepEqual(await snapshot(p), start);
    }
    await input.fill(good);
    await input.press('Enter');
    assert.deepEqual(read(await snapshot(p)), expected);
  }
  assert.equal((await snapshot(p)).inbounds[0], null);
});

test('unusual sections remain visible, mobile focus and touch targets stay usable', async t => {
  const p = await fixture(t, {
    inbounds: [null, 1, { type: 'mixed', tag: {} }], endpoints: [null],
    dns: { rules: {}, memory_cache_capacity: 32 }, http_clients: [{ tag: {} }], ntp: false
  });
  assert.equal(await p.getByText(/入站 #\d 格式无效/).count(), 3);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => getComputedStyle(document.activeElement).outlineWidth), '2px');
  assert.ok(await p.evaluate(() => document.activeElement.offsetHeight >= 40));
  const capacity = p.getByLabel('DNS 缓存容量');
  await capacity.fill('-1');
  await capacity.blur();
  assert.equal((await snapshot(p)).dns.memory_cache_capacity, 32);
  await capacity.fill('64');
  await capacity.blur();
  assert.equal((await snapshot(p)).dns.memory_cache_capacity, 64);
});

// The selectors below work against both the pre-fix UI and the current UI.
for (const race of [false, true]) {
  test(race ? 'audit P1-10 in-flight edit' : 'audit A-01 dirty keys', async t => {
    const p = await fixture(t, {}, { available: true, proxyMode: 0, bypassAppsList: 'one\ntwo' });
    const mode = p.locator('select').filter({ has: p.locator('option[value="3"]') });
    await mode.selectOption('3');
    await button(p, '保存 tproxy.conf 设置').click();
    if (!race) {
      const { expectedWorkDir, ...patch } = await p.evaluate(() => calls[0]);
      assert.deepEqual(patch, { PROXY_MODE: 3 });
      return;
    }
    await mode.selectOption('2');
    await p.evaluate(() => finish({ proxyMode: 3 }));
    await p.waitForFunction(() => refreshes === 1);
    await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await mode.inputValue(), '2');
  });
}

for (const [hint, text] of [
  ['1400', '-1.5'], ['7080', '65536'], ['如 41641, 3478', '1,0,65536'],
  ['400MB', 'bad'], ['16384', '-1'], ['127.0.0.1:9090', 'localhost:0'],
  ['9999', '70000'], ['123', '70000'], ['30m0s', 'bad']
]) {
  test('audit P1-11 ' + hint, async t => {
    const p = await fixture(t, {
      inbounds: [{ type: 'tun' }, { type: 'mixed' }, { type: 'ebpf' }],
      services: [{ type: 'api' }], ntp: {}
    });
    const input = p.getByPlaceholder(hint, { exact: true });
    const before = await snapshot(p);
    await input.fill(text);
    await input.blur();
    assert.deepEqual(await snapshot(p), before);
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
  });
}

test('audit P1-11 blank quick port', async t => {
  const p = await fixture(t, {});
  const switcher = button(p, '切为 TPROXY');
  await switcher.locator('..').locator('input').fill('');
  if (await switcher.isEnabled()) await switcher.click();
  assert.deepEqual(await snapshot(p), {});
});

for (const [key, kind, value] of [['a', 'boolean'], ['n', 'number', ''], ['n', 'number', '0x10'], ['n', 'json', '[1e400]']]) {
  test('audit P1-14 ' + kind + ' ' + (value ?? 'duplicate'), async t => {
    const p = await fixture(t, { a: false });
    await button(p, 'JSONC 树').click();
    await button(p, '新增键').click();
    await p.getByPlaceholder(/键名 \(如/).fill(key);
    if (value !== undefined) {
      await p.locator('.stat-box select').first().selectOption(kind);
      await p.locator('.stat-box input').last().fill(value);
    }
    await button(p, '写入').click();
    assert.deepEqual(await snapshot(p), { a: false });
    assert.equal(await p.evaluate(() => messages.at(-1).ok), false);
  });
}

test('audit P1-15 deleted target', async t => {
  const p = await fixture(t, { list: [{ tag: 'A' }, { tag: 'B' }] });
  await button(p, 'JSONC 树').click();
  await p.getByRole('button', { name: /^list/ }).click();
  const row = p.locator('.row-between').filter({ hasText: '[0] (A)' });
  await button(row, '新增键').click();
  await p.getByPlaceholder(/键名 \(如/).fill('x');
  await button(row, '删除').click();
  assert.equal(await button(p, '写入').count(), 0);
});

for (const ebpf of [false, true]) {
  test('audit P1-16 ' + (ebpf ? 'bypass' : 'rename'), async t => {
    const cfg = { endpoints: [{ type: 'tailscale', tag: 'old', ephemeral: true }],
      inbounds: [{ type: 'ebpf', local: { enabled: false } }],
      route: { final: 'old' }, dns: { rules: [{ server: 'ts-dns', domain_suffix: ['a', 'b'] }] } };
    const p = await fixture(t, cfg);
    if (ebpf) {
      await button(p, '更新').click();
      assert.equal((await snapshot(p)).inbounds[0].local.enabled, false);
    } else {
      await field(p, '端点 Tag').fill('new');
      await button(p, '应用 Tailscale 修改').click();
      cfg.endpoints[0].tag = cfg.route.final = 'new';
      assert.deepEqual(await snapshot(p), cfg);
    }
  });
}
