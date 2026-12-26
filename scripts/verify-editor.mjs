import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../src/components/__tests__/w2aBrowser.mjs';

import { screen, view, dirty, switchFile } from '../src/components/__tests__/w2aAuditFixture.mjs';

test('CodeTab keeps line input focused across the next frame after repeated searches', async t => {
  const page = await mount(t, true);
  await page.getByPlaceholder('搜索源码关键词…').fill('one');
  const results = await page.evaluate(async () => {
    const search = document.querySelector('button[aria-label="↓"]');
    const line = document.querySelector('input[placeholder="行号"]');
    const jump = line.nextElementSibling;
    const editor = document.querySelector('textarea');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (let i = 0; i < 30; i++) {
      search.click();
      if (editor.selectionStart !== (i % 2 ? 10 : 4)) return 'wrong search hit ' + i;
      line.focus();
      set.call(line, String(i % 2 ? 3 : 2));
      line.dispatchEvent(new Event('input', { bubbles: true }));
      await frame();
      if (document.activeElement !== line || jump.disabled) return 'focus or jump lost ' + i;
      jump.click();
      if (editor.selectionStart !== (i % 2 ? 8 : 2) || editor.selectionEnd !== (i % 2 ? 13 : 7)) {
        return 'wrong jump selection ' + i;
      }
    }
    return 'ok';
  });
  assert.equal(results, 'ok');
});

test('CodeTab jumps from diff before the next frame without stealing focus back', async t => {
  const p = await screen(t);
  await dirty(p, '{\n  "route": ]\n}');
  await p.getByRole('button', { name: '变更 Diff' }).click();
  await p.getByRole('button', { name: '点击定位' }).first().waitFor();
  const result = await p.evaluate(async () => {
    const locate = [...document.querySelectorAll('button')].find(b => b.textContent === '点击定位');
    locate.click();
    await Promise.resolve();
    const editor = document.querySelector('.code-editor-area');
    const selected = document.activeElement === editor && editor.selectionStart === 2;
    const input = document.querySelector('input[placeholder="行号"]');
    input.focus();
    await new Promise(resolve => requestAnimationFrame(resolve));
    return [selected, document.activeElement === input];
  });
  assert.deepEqual(result, [true, true]);
});

test('App binds companion snapshots, workspace epoch and the non-default config', async t => {
  const p = await screen(t);
  await p.evaluate(() => {
    documents['B.json'] = JSON.stringify({
      route: { rule_set: [{ tag: 'T', type: 'local', format: 'source', path: 'custom/a.json' }] },
      providers: [{ tag: 'P', type: 'local', path: 'custom/p.json' }]
    });
  });
  await switchFile(p, 'B.json');
  await view(p, 'Rules');
  assert.deepEqual(await p.evaluate(() => [
    RulesTab.companionsLoading, RulesTab.localRuleSetMeta?.T?.status, typeof RulesTab.workspaceEpoch
  ]), [false, 'ok', 'number']);
  assert.equal(await p.evaluate(() => RulesTab.onSaveLocalRuleSet('T', { rules: [] }, 'custom/b.json')), false);
  await view(p, 'Providers');
  const binding = await p.evaluate(async () => {
    const props = ProvidersTab;
    const file = props.providerFiles.P;
    const node = { tag: 'N', type: 'direct' };
    const save = meta => props.onSaveLocalProvider('P', [{ ...node, raw: node }], 'custom/p.json', meta);
    const stale = await save({ ...file.meta });
    const ok = await save(file.meta);
    return [props.companionsLoading, props.workspaceEpoch === RulesTab.workspaceEpoch,
      props.expectedWorkDir === window.dir, props.configFiles.includes('B.json'), props.activeConfigFile,
      typeof props.onProviderFetched, stale, ok, writes.length, writes[0]?.rel,
      JSON.parse(writes[0].text.split('\n').slice(1).join('\n')).outbounds];
  });
  assert.deepEqual(binding, [false, true, true, true, 'B.json', 'function', false, true, 1,
    'custom/p.json', [{ tag: 'N', type: 'direct' }]]);
  await view(p, 'Features');
  assert.ok(await p.evaluate(() => FeaturesTab.expectedWorkDir === window.dir &&
    FeaturesTab.workspaceEpoch === ProvidersTab.workspaceEpoch));
});
