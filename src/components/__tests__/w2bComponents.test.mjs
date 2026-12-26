import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// Bundle in memory so tests exercise React's real event handling without a dev server.
let browser, script;
before(async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { analyzeConfig, parseProviderFile } from './src/core/analyzer';
      import { RulesTab } from './src/components/RulesTab';
      import { ProvidersTab } from './src/components/ProvidersTab';
      import { EditNodeModal } from './src/components/EditNodeModal';
      import { DialogProvider } from './src/components/DialogProvider';
      import { renameDns } from './src/components/dnsReferences';
      import { validDuration, validPort, validRange } from './src/components/rulesInputs';
      import { providerConflict } from './src/components/providerPaths';
      import { HttpBridge } from './src/adapters/httpBridge';
      import { workspaceProviderWriter, legacyWriter, localError } from './src/components/providerLocal';
      import { parseJsonc } from './src/core/jsonc';
      const root = createRoot(document.querySelector('main'));
      const views = { RulesTab, ProvidersTab, EditNodeModal };
      const calls = { saves: [], updates: [], notices: [], fetches: [], received: [] };
      let view, props;
      const render = () => {
        const Tag = views[view];
        flushSync(() => root.render(<DialogProvider><Tag {...props}/></DialogProvider>));
      };
      function mount(name, config = {}, options = {}) {
        view = name;
        const rawConfig = JSON.stringify(config);
        props = {
          rawConfig, analysis: analyzeConfig(rawConfig, null), providerFiles: {}, localRuleSets: {},
          onSave: node => calls.saves.push(node),
          onClose: () => {},
          onNotify: (...args) => calls.notices.push(args),
          onUpdateConfig: value => {
            const raw = typeof value === 'function' ? value(props.rawConfig) : value;
            calls.updates.push(parseJsonc(raw).data);
            props = { ...props, rawConfig: raw, analysis: analyzeConfig(raw, null) };
            render();
          },
          onSaveLocalRuleSet: async (...args) => { calls.saves.push(args); },
          onSaveLocalProvider: async (...args) => { calls.saves.push(args); },
          onProviderFetched: (...args) => calls.received.push(args),
          ...options
        };
        render();
      }
      Object.assign(window, { HttpBridge, workspaceProviderWriter, mount, calls, analyzeConfig, parseProviderFile, renameDns, validDuration,
        validPort, validRange, providerConflict, legacyWriter, localError, parseJsonc });
    ` },
    write: false, format: 'iife', jsx: 'automatic', bundle: true, platform: 'browser'
  });
  script = bundle.outputFiles[0].text;
  browser = await chromium.launch({ headless: true, channel: process.env.W2B_BROWSER || 'msedge' });
});
after(async () => browser?.close());

async function pageFor(t) {
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(3500);
  page.on('pageerror', err => errors.push(err.name));
  page.on('console', msg => { if (/maximum update depth/i.test(msg.text())) errors.push('loop'); });
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: script });
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const source = { tag: 'proxy', type: 'local', format: 'source', path: './source/proxy.json' };
const local = { type: 'local', tag: 'P', path: './source/P.json' };
const ssh = { tag: 'N', type: 'ssh', server: 'test.invalid' };

test('binary, missing format, duplicate, changed path and failed reads cannot save', async t => {
  const p = await pageFor(t);
  for (const [defs, state] of [
    [[{ ...source, format: 'binary' }]], [[{ ...source, path: 'list.srs' }]],
    [[{ ...source, format: undefined }]], [[source, { ...source, format: 'binary' }]],
    [[source], 'read_error'], [[source], 'parse_error'], [[source], 'loading'], [[source], 'stale']
  ]) {
    await p.evaluate(([defs, state]) => mount('RulesTab', { route: { rule_set: defs } }, {
      localRuleSets: { proxy: { rules: [{ port: [80] }] } },
      companionsLoading: state === 'loading',
      localRuleSetMeta: { proxy: { status: state, relPath: state === 'stale' ? 'other.json' : 'source/proxy.json' } }
    }), [defs, state]);
    assert.equal(await button(p, '添加并生效').isDisabled(), true);
    assert.match(await p.getByRole('alert').first().innerText(), /只读/);
  }
  assert.equal(await p.evaluate(() => calls.saves.length), 0);
});

test('Enter queues changes against last save, keeps new input and complex rules', async t => {
  const p = await pageFor(t);
  await p.evaluate(rs => mount('RulesTab', { route: { rule_set: [rs] } }, {
    localRuleSets: { proxy: { rules: [{ port: 80, domain: ['keep'] }], extra: 42 } },
    onSaveLocalRuleSet: async (...args) => {
      calls.saves.push(args);
      if (calls.saves.length === 1) await new Promise(resolve => { window.release = resolve; });
    }
  }), source);
  const input = p.locator('textarea').first();
  for (const value of ['one.test', 'two.test']) {
    await input.fill(value);
    await input.press('Enter');
  }
  await input.fill('three.test');
  assert.equal(await p.evaluate(() => calls.saves.length), 1);
  await p.evaluate(() => release());
  await p.waitForFunction(() => calls.saves.length === 2);
  assert.equal(await input.inputValue(), 'three.test');
  const [tag, doc, path] = await p.evaluate(() => calls.saves[1]);
  assert.equal(tag, 'proxy');
  assert.equal(path, source.path);
  assert.equal(doc.extra, 42);
  assert.deepEqual(doc.rules, [{ port: 80, domain: ['keep'] }, { domain_suffix: ['one.test', 'two.test'] }]);
});

test('no outbounds, malformed provider, group, DNS and logical rules render safely', async t => {
  const p = await pageFor(t);
  for (const cfg of [{}, { outbounds: null }, { providers: [null, { tag: 'P', type: 'local', path: 1 }],
    outbounds: [null, { type: 'selector', tag: 'A', outbounds: [{}] }] }]) {
    await p.evaluate(c => mount('ProvidersTab', c), cfg);
    await p.waitForTimeout(60);
    assert.equal(await button(p, '解析并导入节点').count(), 1);
  }
  await p.evaluate(() => mount('RulesTab', { dns: { servers: [{ tag: {} }] },
    route: { rules: [{ type: 'logical', rules: {} }, { unknown_test: true }] } }));
  assert.match(await p.locator('main').innerText(), /结构错误/);
  assert.match(await p.locator('main').innerText(), /无法确定/);
});

test('no path never falls back to R2, blocked files cannot be edited or imported', async t => {
  const p = await pageFor(t);
  for (const error of ['path', 'loadError', 'parseError', 'stale', 'loading']) {
    await p.evaluate(([local, error]) => {
      const providers = [{ ...local, path: error === 'path' ? undefined : local.path },
        { ...local, tag: 'R2', path: './source/R2.json' }];
      mount('ProvidersTab', { providers }, { companionsLoading: error === 'loading',
        providerFiles: { P: { nodes: [], meta: null, [error]: 'test',
          relPath: error === 'stale' ? 'other.json' : 'source/P.json' } } });
    }, [local, error]);
    await p.locator('textarea').first().fill(JSON.stringify([ssh]));
    assert.ok(await button(p, '解析并导入节点').isDisabled());
    assert.ok(await button(p, '按协议模板新建').last().isDisabled());
  }
  assert.equal(await p.evaluate(() => calls.saves.length), 0);
});

test('provider writes carry raw nodes, tag, path and metadata, legacy JSONC retains header and siblings', async t => {
  const p = await pageFor(t);
  await p.evaluate(([provider, node]) => {
    const raw = '# upload=7\n' + '{"extra": 9, /*keep*/ "outbounds":[' + JSON.stringify(node) + ']}';
    window.file = { ...parseProviderFile(raw), raw, relPath: 'source/P.json' };
    mount('ProvidersTab', { providers: [provider] }, { workspaceEpoch: 12, providerFiles: { P: file } });
  }, [local, ssh]);
  await button(p, '编辑').click();
  await p.locator('[role=dialog] input').first().fill('renamed');
  await button(p, '保存节点').click();
  const [tag, nodes, rel, meta] = await p.evaluate(() => calls.saves[0]);
  assert.equal(tag, 'P');
  assert.equal(nodes[0].raw.tag, 'renamed');
  assert.equal(rel, 'source/P.json');
  assert.equal(meta.upload, 7);
  assert.ok(await p.evaluate(async () => {
    let saved;
    const save = legacyWriter({
      readFile: async () => ({ content: file.raw }),
      writeFile: async (path, text) => { saved = text; return { ok: true }; }
    }, { providerFiles: { P: file }, onProviderFetched() {} }, () => true);
    await save(...calls.saves[0]);
    let correct = false;
    const adapter = workspaceProviderWriter({ providerFiles: { P: file },
      handleSaveLocalProvider: (tag, nodes, path, original) => {
        correct = original === file && path === file.relPath && nodes[0].tag === 'renamed' && !nodes[0].raw;
      }
    });
    await adapter(...calls.saves[0]);
    if (!correct) return false;
    const broken = { ...file, raw: '{"outbounds":[{},{}]}' };
    return saved.startsWith('# upload=7\n') && saved.includes('/*keep*/') && saved.includes('"extra": 9')
      && saved.includes('renamed') && !!localError(broken, file.relPath);
  }));
});

test('sanitized tags and normalized provider, rule set and config paths cannot collide', async t => {
  const p = await pageFor(t);
  await p.evaluate(() => mount('ProvidersTab', { providers: [{ tag: 'X_Y', type: 'local', path: 'source/A.json' }],
    route: { rule_set: [{ tag: 'B', type: 'local', path: '.\\SOURCE\\.\\B.json' }] } },
    { configFiles: ['source/C.json'] }));
  const trigger = button(p, '添加订阅');
  await trigger.click();
  await button(p, '本地 Provider 文件').click();
  const dialog = p.getByRole('dialog');
  for (const tag of ['X Y', 'A', 'B', 'C', 'config']) {
    await dialog.getByPlaceholder('如 AirportB').fill(tag);
    assert.ok(await button(p, '确认添加订阅').isDisabled());
    assert.match(await dialog.getByRole('alert').innerText(), /重复|冲突/);
  }
  await dialog.getByPlaceholder('如 AirportB').fill('available');
  assert.ok(await button(p, '确认添加订阅').isEnabled());
  await button(p, '确认添加订阅').focus();
  await p.keyboard.press('Tab');
  assert.ok(await button(p, '关闭').evaluate(el => el === document.activeElement));
  await p.keyboard.press('Shift+Tab');
  assert.ok(await button(p, '确认添加订阅').evaluate(el => el === document.activeElement));
  await p.keyboard.press('Escape');
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  assert.equal(await p.evaluate(() => calls.updates.length), 0);
});

test('node editor validates range and patches HTTP path without enabling disabled uTLS', async t => {
  const p = await pageFor(t);
  await p.evaluate(node => mount('EditNodeModal', {}, { node }), ssh);
  assert.equal(await p.locator('input').nth(2).inputValue(), '22');
  for (const v of ['', '0', '-1', '65536', '1.5', 'NaN']) {
    await p.locator('input').nth(2).fill(v);
    await button(p, '保存节点').click();
    assert.match(await p.getByRole('alert').innerText(), /端口/);
  }
  assert.equal(await p.evaluate(() => calls.saves.length), 0);
  const node = { ...ssh, type: 'vless', server_port: 8443, extra: true,
    transport: { type: 'http', host: ['test.invalid'], path: '/before' },
    tls: { enabled: true, utls: { enabled: false, fingerprint: 'chrome', extra: true } } };
  await p.evaluate(node => { mount('ProvidersTab'); mount('EditNodeModal', {}, { node }); }, node);
  await p.locator('.field').filter({ hasText: 'HTTP Path' }).locator('input').fill('/after');
  await button(p, '保存节点').click();
  assert.deepEqual(await p.evaluate(() => calls.saves[0]), { ...node, transport: { ...node.transport, path: '/after' } });
});

test('DNS insert before unconditional route, nested rename and resolver options', async t => {
  const p = await pageFor(t);
  await p.evaluate(() => mount('RulesTab', {
    dns: { servers: [{ tag: 'D', type: 'local' }], final: 'D', rules: [{ action: 'route', server: 'D' }] },
    route: { rules: [{ type: 'logical', rules: [{ action: 'resolve', server: 'D' }] }],
      default_domain_resolver: { server: 'D', disable_cache: true } },
    outbounds: [{ tag: 'N', type: 'ssh', server: 'D' }]
  }));
  await p.getByPlaceholder(/逗号或空格分隔/).fill('new.test');
  await button(p, '添加 DNS 规则').click();
  const cfg = await p.evaluate(() => {
    const c = calls.updates[0];
    return parseJsonc(renameDns(JSON.stringify(c), c, 0, 'D', 'E')).data;
  });
  assert.deepEqual(cfg.dns.rules[0].domain_suffix, ['new.test']);
  assert.equal(cfg.dns.rules[1].server, 'E');
  assert.equal(cfg.route.rules[0].rules[0].server, 'E');
  assert.deepEqual(cfg.route.default_domain_resolver, { server: 'E', disable_cache: true });
  assert.equal(cfg.outbounds[0].server, 'D');
});

test('toolkit keeps transport options, reports failed clipboard and clears preview on switch', async t => {
  const p = await pageFor(t);
  await p.evaluate(local => {
    const node = tag => ({ type: 'vless', server: 'test.invalid', server_port: 443, tag,
      uuid: 'demo', transport: { type: 'ws', max_early_data: 512 } });
    const file = tag => parseProviderFile(JSON.stringify([node(tag)]));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    mount('ProvidersTab', { providers: [local, { ...local, tag: 'B', path: 'source/B.json' }] },
      { providerFiles: { P: file('P'), B: file('B') } });
  }, local);
  await button(p, '导出链接').click();
  assert.ok(await p.locator('textarea[readonly]').evaluate(el => el.value.includes('ed=512')));
  assert.equal(await p.evaluate(() => calls.notices.at(-1)[1]), false);
  await p.locator('select').filter({ has: p.locator('option[value=B]') }).selectOption('B');
  assert.equal(await p.locator('textarea[readonly]').count(), 0);
  await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async () => { throw new Error('denied'); } }
  }));
  await button(p, '导出 Base64').click();
  await p.waitForFunction(() => calls.notices.length > 1);
  assert.equal(await p.evaluate(() => calls.notices.at(-1)[1]), false);
});

test('workspace guard, 409/422 and delayed responses leave cached subscriptions untouched', async t => {
  const p = await pageFor(t);
  await p.evaluate(() => {
    window.fetch = async (url, opts) => {
      const req = JSON.parse(opts.body);
      calls.fetches.push([req.expectedWorkDir, req.workspaceEpoch, opts.headers['X-SB-WorkDir'], url]);
      if (calls.fetches.length === 1) return Response.json({ error: 'conflict' }, { status: 409 });
      if (calls.fetches.length === 2) return Response.json({ error: 'invalid', errors: ['bad'] }, { status: 422 });
      return new Promise(resolve => { window.finish = data => resolve(Response.json(data)); });
    };
    window.openWorkspace = workspaceEpoch => mount('ProvidersTab', {
      providers: [{ tag: 'P', type: 'remote', path: 'source/P.json', url: 'https://example.invalid' }]
    }, { workspaceEpoch, expectedWorkDir: '目录', bridge: new HttpBridge() });
    openWorkspace(5);
  });
  const update = button(p, '立即更新');
  for (const [i, reason] of ['conflict', 'invalid'].entries()) {
    await update.click();
    await p.waitForFunction(i => calls.notices.length > i, i);
    const [notice, ok] = await p.evaluate(i => calls.notices[i], i);
    assert.equal(ok, false);
    assert.match(notice, new RegExp(reason));
  }
  await update.click();
  await p.evaluate(() => {
    openWorkspace(6);
    finish({ ok: true, content: '[{"tag":"old"}]' });
  });
  assert.deepEqual(await p.evaluate(() => calls.fetches[2]), ['目录', 5, undefined, '/api/sub/fetch']);
  assert.equal(await p.evaluate(() => calls.received.length), 0);
  await update.click();
  await p.evaluate(() => finish({ ok: true, content: '[{"tag":"new"}]' }));
  await p.waitForFunction(() => calls.received.length);
  assert.equal(await p.evaluate(() => calls.received[0][2]), 6);
});

test('inline collision keeps modal open, cleared group selection stays empty', async t => {
  const p = await pageFor(t);
  await p.evaluate(ssh => mount('ProvidersTab', {
    outbounds: [ssh, { type: 'selector', tag: 'G', outbounds: ['N'] }],
    endpoints: [{ type: 'wireguard', tag: 'E' }]
  }), ssh);
  await button(p, '编辑').click();
  for (const tag of ['G', 'E']) {
    await p.getByRole('dialog').locator('input').first().fill(tag);
    await button(p, '保存节点').click();
    assert.match(await p.getByRole('alert').innerText(), /重复/);
  }
  await p.keyboard.press('Escape');
  await p.getByRole('checkbox', { name: 'G', exact: true }).uncheck();
  await p.locator('textarea').first().fill(JSON.stringify({ outbounds: [{ ...ssh, tag: 'New' }] }));
  await button(p, '解析并导入节点').click();
  const updates = await p.evaluate(() => calls.updates);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].outbounds[1].outbounds, ['N']);
});

test('mixed ports, invalid marks and durations cannot reach the draft', async t => {
  const p = await pageFor(t);
  await p.evaluate(() => mount('RulesTab', {}));
  const route = p.locator('.card').filter({ hasText: '主路由规则编排' });
  await route.locator('select').first().selectOption('port');
  await route.locator('input').last().fill('80,65536,abc');
  await button(route, '添加规则').click();
  await p.getByPlaceholder('mark', { exact: true }).fill('-1.5');
  await p.getByPlaceholder('如 300ms').fill('abc');
  await p.getByPlaceholder('如 300ms').blur();
  assert.equal(await p.evaluate(() => calls.updates.length), 0);
  assert.ok(await p.evaluate(() => validDuration('48h') && validDuration('300ms') && !validDuration('0s')
    && !validDuration('1h5') && !validRange('80:1') && validPort('65535')));
});

test('AS3A P1-02 both provider fields contribute to preview, split by key and edit independently', async t => {
  const p = await pageFor(t);
  await p.evaluate(() => {
    const provider = tag => ({ tag, type: 'local', path: 'source/' + tag + '.json' });
    const file = tag => parseProviderFile(JSON.stringify([{ type: 'socks', tag }]));
    mount('ProvidersTab', {
      providers: [provider('A')], outbound_providers: [provider('B')],
      outbounds: [{ type: 'selector', tag: 'group', use_all_providers: true }]
    }, { providerFiles: { A: file('one'), B: file('two') } });
  });
  await p.getByText('正则命中 2 / 2').waitFor();
  await p.getByLabel('引用全部订阅').uncheck();
  assert.deepEqual(await p.evaluate(() => calls.updates.at(-1).outbounds[0]), {
    tag: 'group', type: 'selector', providers: ['A'], outbound_providers: ['B']
  });
  await p.getByLabel('B 后台测速').check();
  assert.deepEqual(await p.evaluate(() => {
    const cfg = calls.updates.at(-1);
    return [!!cfg.providers[0].health_check, cfg.outbound_providers[0].health_check.enabled];
  }), [false, true]);
  await p.locator('fieldset').filter({ has: p.getByLabel('B 后台测速') }).getByText('删除').click();
  await p.getByText('确认移除', { exact: true }).click();
  assert.deepEqual(await p.evaluate(() => {
    const cfg = calls.updates.at(-1);
    return [cfg.providers[0].tag, cfg.outbound_providers, cfg.outbounds[0].providers, !!cfg.outbounds[0].outbound_providers];
  }), ['A', [], ['A'], false]);
});
