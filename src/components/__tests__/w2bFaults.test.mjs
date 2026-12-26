import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// Optional negative control: use the same DOM and core but load the original
// components from a local Git commit, without checking out any files.
const base = process.env.W2B_BASE;
let browser, script;
before(async () => {
  if (base) assert.match(base, /^[a-f0-9]{7,40}$/i);
  const { outputFiles } = await build({
    plugins: base ? [{
      name: 'base-components',
      setup(api) {
        api.onLoad({ filter: /[\\/]src[\\/]components[\\/][A-Z][^\\/]+\.tsx$/ }, ({ path }) => {
          const key = relative(process.cwd(), path).replaceAll('\\', '/');
          return { contents: execFileSync('git', ['show', base + ':' + key], { encoding: 'utf8' }), loader: 'tsx' };
        });
      }
    }] : [],
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { analyzeConfig, parseProviderFile } from './src/core/analyzer';
      import { parseJsonc } from './src/core/jsonc';
      import { RulesTab } from './src/components/RulesTab';
      import { ProvidersTab } from './src/components/ProvidersTab';
      import { EditNodeModal } from './src/components/EditNodeModal';
      import { DialogProvider } from './src/components/DialogProvider';

      const root = createRoot(document.body.appendChild(document.createElement('main')));
      const s = { saves: [], updates: [], messages: [], received: [], commits: 0 };
      class Guard extends React.Component {
        state = { failed: false };
        static getDerivedStateFromError() { return { failed: true }; }
        componentDidCatch() { s.crash = true; }
        render() { return this.state.failed ? null : this.props.children; }
      }
      const guard = () => { if (++s.commits > 18) throw Error('render limit'); };
      function show(name, cfg, extra) {
        const Component = { rules: RulesTab, nodes: ProvidersTab, edit: EditNodeModal }[name];
        // Isolate each failure: only the loop regression should omit outbounds.
        const raw = JSON.stringify(name === 'nodes' && !extra?.loopProbe ? { outbounds: [], ...cfg } : cfg);
        const props = {
          analysis: analyzeConfig(raw, null), rawConfig: raw, providerFiles: {}, localRuleSets: {},
          onUpdateConfig: v => s.updates.push(parseJsonc(typeof v === 'function' ? v(raw) : v).data),
          onProviderFetched: (...args) => s.received.push(args),
          onSaveLocalRuleSet: async (...v) => { s.saves.push(v); return true; },
          onSaveLocalProvider: async (...v) => { s.saves.push(v); return true; },
          onSave: v => s.saves.push(v), onNotify: (...v) => s.messages.push(v), onClose() {}, ...extra
        };
        flushSync(() => root.render(<Guard><React.Profiler id="guard" onRender={guard}>
          <DialogProvider><Component {...props}/></DialogProvider>
        </React.Profiler></Guard>));
      }
      Object.assign(window, { s, show, parseProviderFile });
    ` }, bundle: true, write: false, platform: 'browser', jsx: 'automatic'
  });
  script = outputFiles[0].text;
  browser = await chromium.launch({ headless: true, channel: process.env.W2B_BROWSER || 'msedge' });
});
after(async () => browser?.close());

const btn = (p, name) => p.getByRole('button', { name, exact: true });
const check = (name, run) => test(name, async t => {
  const p = await browser.newPage();
  p.setDefaultTimeout(2500);
  t.after(() => p.close());
  await p.addScriptTag({ content: script });
  const errors = [];
  p.on('pageerror', e => errors.push(e.name));
  const ok = await run(p);
  assert.deepEqual(errors, []);
  assert.equal(ok, true, 'safety assertion');
});
const rs = { tag: 'proxy', type: 'local', format: 'source', path: 'source/B.json' };
const provider = { tag: 'P', type: 'local', path: 'source/P.json' };
const node = { tag: 'N', type: 'ssh', server: 'test.invalid' };
const cfg = { route: { rule_set: [rs] } };
const group = { type: 'selector', tag: 'G', outbounds: ['N'] };
const pasted = JSON.stringify({ outbounds: [{ ...node, tag: 'New' }] });

for (const [id, defs, status, path = rs.path] of [
  ['P0-05 loading', [rs], 'loading'],
  ['P0-06 stale path', [rs], 'ok', 'source/A.json'],
  ['P0-07 binary', [{ ...rs, format: 'binary', path: 'rules/proxy.srs' }], 'ok'],
  ['P0-07 duplicate', [{ ...rs, format: 'binary' }, rs], 'ok'],
  ['P0-07 unknown format', [{ ...rs, format: undefined }], 'ok'],
  ['P0-08 read', [rs], 'read_error'],
  ['P0-08 parse', [rs], 'parse_error']
]) {
  check(id, async p => {
    await p.evaluate(([defs, status, relPath]) => show('rules', { route: { rule_set: defs } }, {
      localRuleSets: { proxy: { rules: [{ port: [123] }] } }, companionsLoading: status === 'loading',
      localRuleSetMeta: { proxy: { status, relPath } }
    }), [defs, status, path]);
    const input = p.locator('textarea').first();
    if (await input.isEnabled()) { await input.fill('added.test'); await input.press('Enter'); }
    return await btn(p, '添加并生效').isDisabled() && await p.evaluate(() => !s.saves.length);
  });
}

for (const error of ['loadError', 'parseError', 'path', 'stale']) {
  check((error === 'path' ? 'P0-09' : 'P0-08') + ' provider ' + error, async p => {
    await p.evaluate(([v, error]) => show('nodes', {
      providers: [{ ...v, path: error === 'path' ? undefined : v.path }, { ...v, tag: 'R2', path: 'source/R2.json' }]
    }, { providerFiles: { P: { nodes: [], meta: null, [error]: 'bad', relPath: error === 'stale' ? 'other.json' : v.path } } }),
    [provider, error]);
    await p.locator('textarea').first().fill(pasted);
    const add = btn(p, '解析并导入节点');
    if (await add.isEnabled()) await add.click();
    return p.evaluate(() => !s.saves.length);
  });
}

for (const tag of ['X Y', 'Rule', 'Other', 'ConfigFile', 'config']) {
  check('P0-10/D-P0-01 ' + tag, async p => {
    await p.evaluate(() => show('nodes', {
      providers: [{ tag: 'X_Y', type: 'local', path: 'SOURCE/./other.json' }],
      route: { rule_set: [{ type: 'local', tag: 'Rule', path: '.\\source\\{tag}.json' }] }
    }, { configFiles: ['source/ConfigFile.json'] }));
    await btn(p, '添加订阅').click();
    await btn(p, '本地 Provider 文件').click();
    await p.getByPlaceholder('如 AirportB').fill(tag);
    const add = btn(p, '确认添加订阅');
    if (await add.isEnabled()) await add.click();
    return p.evaluate(() => !s.updates.length);
  });
}

for (const [id, view, config] of [
  ['P0-12 provider', 'nodes', { providers: [null] }],
  ['P0-12 non-string path', 'nodes', { providers: [{ ...provider, path: 3 }] }],
  ['P0-12 group', 'nodes', { outbounds: [{ ...group, outbounds: [{}] }] }],
  ['P0-12 DNS', 'rules', { dns: { servers: [{ tag: {} }] } }],
  ['P1-01 omitted', 'nodes', {}], ['P1-01 null', 'nodes', { outbounds: null }]
]) {
  check(id, async p => {
    await p.evaluate(([v, c, loopProbe]) => show(v, c, { loopProbe }), [view, config, id.startsWith('P1-01')]);
    await p.waitForTimeout(90);
    return p.evaluate(() => !s.crash && s.commits < 10 && !!document.querySelector('.card'));
  });
}

check('P1-03 epoch, directory and late fetch', async p => {
  await p.evaluate(() => {
    const c = { providers: [{ tag: 'P', type: 'remote', url: 'https://example.invalid', path: 'source/P.json' }] };
    window.openAt = workspaceEpoch => show('nodes', c, { workspaceEpoch, expectedWorkDir: 'work',
      bridge: { fetchSubscription: opts => new Promise(resolve => { s.opts = opts; s.finish = resolve; }) } });
    openAt(1);
  });
  await btn(p, '立即更新').click();
  await p.evaluate(() => { openAt(2); s.finish({ ok: true, content: '[{"tag":"N"}]' }); });
  return p.evaluate(() => s.opts.expectedWorkDir === 'work' && s.opts.workspaceEpoch === 1 && !s.received.length);
});

check('P1-04 serial Enter', async p => {
  await p.evaluate(c => {
    const draw = doc => {
      const meta = { status: 'ok', relPath: 'source/B.json' };
      s.current = meta;
      show('rules', c, {
        localRuleSets: { proxy: doc }, localRuleSetMeta: { proxy: meta },
        onSaveLocalRuleSet: async (tag, data) => {
          if (s.current !== meta) { s.stale = true; return false; }
          s.saves.push(data);
          if (s.saves.length === 1) await new Promise(r => { s.finish = r; });
          draw(data);
          return true;
        }
      });
    };
    draw({ rules: [] });
  }, cfg);
  const input = p.locator('textarea').first();
  for (const v of ['a.test', 'b.test']) { await input.fill(v); await input.press('Enter'); }
  await p.evaluate(() => s.finish());
  await p.waitForFunction(() => s.stale || s.saves.length === 2);
  return p.evaluate(() => !s.stale && s.saves[1].rules[0].domain_suffix.join() === 'a.test,b.test');
});

check('P1-04 provider lock', async p => {
  await p.evaluate(v => show('nodes', { providers: [v] }, { providerFiles: { P: { nodes: [], meta: null } },
    onSaveLocalProvider: () => new Promise(resolve => { s.saves.push(resolve); }) }), provider);
  await p.locator('textarea').first().fill(pasted);
  await btn(p, '解析并导入节点').evaluate(b => { b.click(); b.click(); });
  return p.evaluate(() => s.saves.length === 1);
});

check('P1-05 preserve header and extra properties on old App', async p => {
  await p.evaluate(v => {
    const raw = '# upload=5\n{"extra":3,"outbounds":[]}';
    show('nodes', { providers: [v] }, {
      providerFiles: { P: { ...parseProviderFile(raw), raw, relPath: v.path } },
      bridge: { readFile: async () => ({ content: raw }), writeFile: async (_, text) => {
        s.text = text; return { ok: true };
      } },
      onSaveLocalProvider: async (_, outbounds) => { s.text = JSON.stringify({ outbounds }); return true; }
    });
  }, provider);
  await p.locator('textarea').first().fill(pasted);
  await btn(p, '解析并导入节点').click();
  await p.waitForFunction(() => !!s.text);
  return p.evaluate(() => s.text.startsWith('# upload=5\n') && JSON.parse(s.text.split('\n').slice(1).join('\n')).extra === 3);
});

for (const [field, invalid] of [['默认端口', '65536'], ['mark', '-1.5'], ['如 300ms', 'abc']]) {
  check('P1-11 ' + field, async p => {
    await p.evaluate(() => show('rules', { dns: { servers: [{ type: 'udp', tag: 'd' }] } }));
    const input = p.getByPlaceholder(field, { exact: true });
    await input.fill(invalid);
    await input.blur();
    return p.evaluate(() => !s.updates.length);
  });
}

for (const value of [null, '-1', '0', '1.5', '65536', '']) {
  check('P1-12 SSH ' + (value ?? 'default'), async p => {
    await p.evaluate(node => show('edit', {}, { node }), node);
    if (value !== null) await p.locator('input').nth(2).fill(value);
    await btn(p, '保存节点').click();
    return p.evaluate(v => v === null ? s.saves[0]?.server_port === 22 : !s.saves.length, value);
  });
}

check('P1-13 transport and disabled uTLS', async p => {
  await p.evaluate(() => show('edit', {}, { node: { type: 'vless', tag: 'N', transport: { type: 'http', path: '/a' },
    tls: { enabled: true, utls: { enabled: false, fingerprint: 'chrome' } } } }));
  await p.locator('.field').filter({ hasText: 'HTTP Path' }).locator('input').fill('/b');
  await btn(p, '保存节点').click();
  return p.evaluate(() => s.saves[0].transport.path === '/b' && s.saves[0].tls.utls.enabled === false);
});

const dns = { servers: [{ type: 'local', tag: 'D' }, { type: 'local', tag: 'E' }], rules: [{ action: 'route', server: 'D' }] };
check('P1-17 route resolve', async p => {
  await p.evaluate(dns => show('rules', { dns, route: { rules: [{ action: 'resolve', server: 'D' }] } }), dns);
  await btn(p, '重命名').first().click();
  await p.locator('.modal-box input').fill('new');
  await btn(p, '确定').click();
  await p.waitForFunction(() => s.updates.length);
  return p.evaluate(() => s.updates[0].route.rules[0].server === 'new');
});
check('P1-17 preserve resolver', async p => {
  await p.evaluate(dns => show('rules', { dns, route: { default_domain_resolver: { server: 'D', rewrite_ttl: 22 } } }), dns);
  await p.locator('.field').filter({ hasText: '默认域名解析器' }).locator('select').first().selectOption('E');
  return p.evaluate(() => s.updates[0].route.default_domain_resolver.rewrite_ttl === 22);
});
check('P1-18 fallback', async p => {
  await p.evaluate(dns => show('rules', { dns }), dns);
  await p.getByPlaceholder(/逗号或空格分隔/).fill('test.invalid');
  await btn(p, '添加 DNS 规则').click();
  return p.evaluate(() => !!s.updates[0].dns.rules[0].domain_suffix);
});
check('P1-19 keep group selected by tag', async p => {
  await p.evaluate(([n, g]) => show('nodes', { outbounds: [n, g, { ...g, tag: 'H' }] }), [node, group]);
  const groups = p.getByRole('group', { name: '策略组', exact: true });
  await groups.getByRole('button').last().click();
  await p.evaluate(g => show('nodes', { outbounds: [g, { ...g, tag: 'H' }] }), group);
  return (await groups.locator('button[aria-pressed=true]').innerText()).includes('H');
});
check('P1-19 deliberate empty selection', async p => {
  await p.evaluate(([n, g]) => show('nodes', { outbounds: [n, g] }), [node, group]);
  await p.getByRole('checkbox', { name: 'G', exact: true }).uncheck();
  await p.locator('textarea').first().fill(pasted);
  await btn(p, '解析并导入节点').click();
  return p.evaluate(() => s.updates[0].outbounds[1].outbounds.length === 1);
});
check('P1-19 no invented direct', async p => {
  await p.evaluate(n => show('nodes', { outbounds: [n] }), node);
  await btn(p, '新建策略组').click();
  await p.getByPlaceholder('如 Japan / IPv6-Auto').fill('G');
  await p.getByRole('checkbox', { name: 'N', exact: true }).uncheck();
  return btn(p, '确认创建').isDisabled();
});
check('P1-20 duplicate endpoint', async p => {
  await p.evaluate(n => show('nodes', { outbounds: [n], endpoints: [{ type: 'wireguard', tag: 'E' }] }), node);
  await btn(p, '编辑').click();
  await p.locator('.modal-box input').first().fill('E');
  await p.locator('.modal-box input').first().press('Tab');
  await btn(p, '保存节点').click();
  return p.evaluate(() => !s.updates.length && !!document.querySelector('.modal-box'));
});
for (const isGroup of [true, false]) {
  check('W1-C refused ' + (isGroup ? 'group' : 'provider') + ' delete', async p => {
    await p.evaluate(([v, isGroup]) => show('nodes', { providers: [v], route: { final: 'G' },
      outbounds: [{ type: 'selector', tag: 'G', providers: ['P'] }] }), [provider, isGroup]);
    await btn(p, isGroup ? '删除此组' : '删除').click();
    await btn(p, isGroup ? '确认删除' : '确认移除').click();
    await p.waitForFunction(() => s.messages.length);
    return p.evaluate(() => s.messages.at(-1)[1] === false && !s.updates.length);
  });
}

check('P1-11 provider interval', async p => {
  await p.evaluate(v => show('nodes', { providers: [{ ...v, type: 'remote' }] }), provider);
  const input = p.locator('.field').filter({ hasText: '更新间隔' }).locator('input').first();
  await input.fill('48x');
  await input.blur();
  return p.evaluate(() => !s.updates.length);
});
check('P1-11 tolerance clear', async p => {
  await p.evaluate(g => show('nodes', { outbounds: [{ ...g, type: 'urltest', tolerance: 20 }] }), group);
  const input = p.locator('.field').filter({ hasText: '切换容差' }).locator('input');
  await input.fill('');
  await input.blur();
  return p.evaluate(() => s.updates.length === 1 && !Object.hasOwn(s.updates[0].outbounds[0], 'tolerance'));
});
check('P1-12 invalid hopping range', async p => {
  await p.evaluate(() => show('edit', {}, { node: { tag: 'H', type: 'hysteria2', server_port: 443 } }));
  await p.getByPlaceholder('如 20000:30000').fill('80:443,900:800');
  await btn(p, '保存节点').click();
  return p.evaluate(() => s.saves.length === 0);
});
check('P2-07 mixed ports', async p => {
  await p.evaluate(() => show('rules', {}));
  const card = p.locator('.card').filter({ hasText: '主路由规则编排' });
  await card.locator('select').first().selectOption('port');
  await card.locator('input').last().fill('80,65536,abc');
  await btn(card, '添加规则').click();
  return p.evaluate(() => !s.updates.length);
});
for (const key of ['dns', 'route']) {
  check('P2-07 reset hidden ' + key + ' filter', async p => {
    await p.evaluate(key => {
      window.draw = n => show('rules', { [key]: { rules: Array.from({ length: n }, (_, i) => ({ domain: ['domain' + i] })) } });
      draw(9);
    }, key);
    await p.getByPlaceholder(key === 'dns' ? /筛选 DNS/ : /筛选路由/).fill('domain8');
    await p.evaluate(() => draw(8));
    return await p.locator('.rule-row').count() === 8;
  });
}
check('W1-C diagnostic trace', async p => {
  await p.evaluate(() => show('rules', { route: { rules: [{ type: 'logical', rules: {} }, { x: 'unsupported' }] } }));
  const text = await p.locator('main').innerText();
  return text.includes('结构错误') && text.includes('无法确定');
});

check('AS4-P1-05 a pending local node save freezes edits and all dismissal paths', async p => {
  await p.evaluate(n => show('edit', {}, {
    node: n, saving: true, onClose: () => s.messages.push('closed')
  }), node);
  const modal = p.getByRole('dialog');
  if (await modal.locator('input:enabled, button:enabled').count()) return false;
  await p.keyboard.press('Escape');
  await p.locator('.modal-mask').dispatchEvent('click');
  return p.evaluate(() => !s.messages.length && !s.saves.length);
});

check('AS4-P2-03 inline editor cannot overwrite a replacement at the same index', async p => {
  await p.evaluate(n => show('nodes', { outbounds: [n] }), node);
  await btn(p, '编辑').click();
  await p.getByRole('dialog').getByLabel('服务器').fill('edited.invalid');
  await p.evaluate(n => show('nodes', { outbounds: [{ ...n, tag: 'replacement' }] }), node);
  await btn(p, '保存节点').click();
  return p.evaluate(() => !s.updates.length && !!document.querySelector('[role=dialog]'));
});

check('AS4-P2-03 duplicate group and inline tags select the correct index and cannot mutate by tag', async p => {
  await p.evaluate(([n, g]) => show('nodes', {
    outbounds: [n, { ...g, include: 'first' }, { ...n, server: 'second.invalid' }, { ...g, include: 'second' }]
  }), [node, group]);
  const groups = p.getByRole('group', { name: '策略组', exact: true });
  await groups.getByRole('button').last().click();
  const include = p.getByRole('textbox', { name: '包含正则' });
  if (await include.inputValue() !== 'second' || !await include.isDisabled()) return false;
  await btn(p, '编辑').last().click();
  if (await p.getByRole('dialog').getByLabel('服务器').inputValue() !== 'second.invalid') return false;
  await btn(p, '保存节点').click();
  await p.keyboard.press('Escape');
  await btn(p, '删除').last().click();
  return p.evaluate(() => !s.updates.length && !document.querySelector('[role=dialog]'));
});
