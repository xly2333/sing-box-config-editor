import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { screen, view, dirty, switchFile } from './w2aAuditFixture.mjs';

const config = (path = 'custom/a.json', format = 'source') => JSON.stringify({
  route: { rule_set: [{ type: 'local', tag: 'T', format, path }] },
  providers: [{ type: 'local', tag: 'P', path: 'custom/p.json' }]
});
const danger = p => p.locator('.modal-box .btn-danger-solid');
const tick = p => p.evaluate(() => frames());
const entered = (p, name) => p.waitForFunction(k => waits[k]?.entered, name);
const release = (p, name) => p.evaluate(async k => { waits[k].release(); await frames(); }, name);

test('C-P0-01 directory confirmation and Ctrl+S during discovery', async t => {
  const p = await screen(t);
  await dirty(p);
  await view(p, 'Overview');
  await p.evaluate(() => gate('env'));
  await p.locator('.field input').first().fill('D2');
  await p.getByRole('button', { name: '切换目录' }).click();
  await tick(p);
  const consent = await danger(p).count();
  if (consent) await danger(p).click();
  await entered(p, 'env');
  await p.keyboard.press('Control+s');
  assert.deepEqual(await p.evaluate(() => [dir, AppHeader.loading, writes.length]), ['D2', true, 0]);
  assert.equal(consent, 1);
});

test('C-P0-02 late status cannot pair B with A content', async t => {
  const p = await screen(t);
  await p.evaluate(() => {
    gate('env');
    window.oldStatus = OverviewTab.onRefreshEnv();
    window.oldGate = waits.env;
    delete waits.env;
  });
  await switchFile(p, 'B.json');
  await p.evaluate(() => { oldGate.release(); return oldStatus; });
  await tick(p);
  assert.deepEqual(await p.evaluate(() => [AppHeader.activeConfigFile, OverviewTab.rawConfig]), ['B.json', '{"route":{}}']);
});

test('C-P0-03 completion of C backups cannot unlock a pending B read', async t => {
  const p = await screen(t);
  await p.evaluate(() => gate('backups'));
  await switchFile(p, 'C.json');
  await entered(p, 'backups');
  await p.evaluate(() => { gate('B.json'); AppHeader.onSwitchConfigFile('B.json'); });
  await entered(p, 'B.json');
  await release(p, 'backups');
  assert.ok(await p.evaluate(() => AppHeader.loading));
});

test('C-P0-04 save-as locks the selector and rejects a direct switch attempt', async t => {
  const p = await screen(t);
  await p.evaluate(() => { gate('write'); AppHeader.onSaveAs(); });
  await p.locator('.modal-box input').fill('new.json');
  await p.locator('.modal-box .btn-primary').click();
  await entered(p, 'write');
  const locked = await p.locator('.topbar-select').isDisabled();
  await p.evaluate(() => AppHeader.onSwitchConfigFile('B.json'));
  await tick(p);
  await release(p, 'write');
  assert.deepEqual(await p.evaluate(() => [AppHeader.activeConfigFile, OverviewTab.rawConfig]), ['new.json', '{"log":{}}']);
  assert.ok(locked);
});

test('C-P0-05 no A rules or writes while B companion read is pending', async t => {
  const p = await screen(t, config());
  await view(p, 'Rules');
  assert.equal(await p.evaluate(() => RulesTab.localRuleSets.T.rules[0].port), 1);
  await p.evaluate(next => { documents['B.json'] = next; gate('custom/b.json'); }, config('custom/b.json'));
  await switchFile(p, 'B.json');
  await entered(p, 'custom/b.json');
  const result = await p.evaluate(async () => [!!RulesTab.localRuleSets.T,
    await RulesTab.onSaveLocalRuleSet('T', { rules: [] }), writes.length]);
  assert.deepEqual(result, [false, false, 0]);
});

for (const mode of ['path', 'restore', 'import']) {
  test('C-P0-06 new binding after ' + mode, async t => {
    const p = await screen(t, config());
    await view(p, 'Code');
    await p.evaluate(async ({ next, mode }) => {
      if (mode === 'path') CodeTab.onUpdateConfig(next);
      else if (mode === 'restore') {
        window.backupText = next;
        await CodeTab.onRestoreBackup('config.json.20261225-123400.111-11.bak');
      } else {
        gate('custom/b.json');
        window.imported = CodeTab.onImportFile(new File([next], 'new.json'));
      }
      await frames();
    }, { next: config('custom/b.json'), mode });
    if (mode === 'import') await entered(p, 'custom/b.json');
    await view(p, 'Rules');
    if (mode === 'import') {
      const stale = await p.evaluate(() => !!RulesTab.localRuleSets.T);
      await release(p, 'custom/b.json');
      await p.evaluate(() => imported);
      assert.equal(stale, false);
    }
    assert.equal(await p.evaluate(() => RulesTab.localRuleSets.T?.rules[0].port), 2);
  });
}

for (const [id, path, format] of [
  ['C-P0-07', 'custom/a.srs', 'binary'], ['C-P0-07', 'custom/a.srs', 'source'],
  ['C-P0-08', 'custom/unreadable.json', 'source'], ['C-P0-08', 'custom/p.json', 'source']
]) {
  test(id + ' rejects ' + format + ' ' + path, async t => {
    const cfg = JSON.parse(config(path, format));
    delete cfg.providers;
    const p = await screen(t, JSON.stringify(cfg));
    await view(p, 'Rules');
    await p.evaluate(() => RulesTab.onSaveLocalRuleSet('T', { rules: [] }));
    assert.equal(await p.evaluate(() => writes.length), 0);
  });
}

test('C-P0-09 ambiguous legacy fallback cannot overwrite another R2 file', async t => {
  const p = await screen(t, JSON.stringify({ providers: [
    { type:'local', tag:'missing' }, { type:'local', tag:'R2', path:'source/R2.json' }
  ] }));
  await view(p, 'Providers');
  await p.evaluate(() => ProvidersTab.onSaveLocalProvider('source/R2.json', []));
  assert.equal(await p.evaluate(() => writes.length), 0);
});

test('C-P0-11 offline replacement requires consent even for an empty ZIP and retains dirty draft', async t => {
  const p = await screen(t);
  await dirty(p);
  const original = await p.evaluate(() => {
    const bytes = new Uint8Array(22);
    bytes.set([80,75,5,6]);
    window.importing = CodeTab.onImportFile(new File([bytes], 'empty.zip'));
    return CodeTab.rawConfig;
  });
  await tick(p);
  const count = await danger(p).count();
  if (count) await danger(p).click();
  await p.evaluate(() => importing);
  await tick(p);
  assert.equal(await p.evaluate(() => CodeTab.rawConfig), original);
  assert.equal(await p.locator('.toast-err').count(), 1);
  assert.equal(count, 1);
});

test('C-P0-12 null inbounds and endpoints keep overview and source usable', async t => {
  const p = await screen(t);
  await dirty(p, '{"inbounds":[null],"endpoints":[null],"outbounds":[null],"dns":{"servers":{}}}');
  await p.evaluate(() => navigate('overview'));
  await tick(p);
  assert.equal(await p.locator('.topology-grid').count(), 1);
  await view(p, 'Code');
  assert.match(await p.locator('textarea').inputValue(), /inbounds/);
});

test('C-P0-13 unmount settles a mounted confirm', async t => {
  const p = await screen(t);
  assert.equal(await p.evaluate(async () => {
    const pending = dialog.confirm('discard?');
    await frames();
    dispose();
    return Promise.race([pending, new Promise(r => setTimeout(() => r('pending'), 250))]);
  }), false);
});

test('C-P1-02 failed read keeps the previous file and reports only failure', async t => {
  const p = await screen(t);
  await p.evaluate(() => { delete documents['B.json']; AppHeader.onSwitchConfigFile('B.json'); });
  await tick(p);
  assert.deepEqual(await p.evaluate(() => [AppHeader.activeConfigFile, OverviewTab.rawConfig, !!document.querySelector('.toast-err')]),
    ['config.json', '{"log":{}}', true]);
});

for (const mode of ['subscription', 'restore', 'import']) {
  test('C-P1-03 late ' + mode + ' callback cannot edit B', async t => {
    const p = await screen(t);
    await view(p, mode === 'subscription' ? 'Providers' : 'Code');
    await p.evaluate(mode => {
      gate('restore');
      if (mode === 'subscription') {
        const update = ProvidersTab.onUpdateConfig;
        window.job = pause('restore').then(() => update(() => '{"dns":{}}'));
      } else if (mode === 'import') {
        window.job = CodeTab.onImportFile({ name: 'a.json', text: async () => {
          await pause('restore');
          return '{"dns":{}}';
        } });
      } else window.job = CodeTab.onRestoreBackup('config.json.20261225-123400.111-11.bak');
    }, mode);
    await entered(p, 'restore');
    await switchFile(p, 'B.json');
    await release(p, 'restore');
    await p.evaluate(() => job);
    await view(p, 'Overview');
    assert.equal(await p.evaluate(() => OverviewTab.rawConfig), '{"route":{}}');
  });
}

test('C-P1-04 concurrent whole-document edits cannot race or clobber each other', async t => {
  const p = await screen(t, config());
  await view(p, 'Rules');
  await p.evaluate(() => {
    gate('write');
    window.jobs = Promise.all([1,2].map(port => RulesTab.onSaveLocalRuleSet('T', { rules:[{ port }] })));
  });
  await entered(p, 'write');
  await release(p, 'write');
  assert.deepEqual(await p.evaluate(() => jobs), [true, false]);
  assert.equal(await p.evaluate(() => writes.length), 1);
});

test('C-P1-05 preserve provider header and metadata', async t => {
  const p = await screen(t, config());
  await view(p, 'Providers');
  await p.evaluate(() => ProvidersTab.onSaveLocalProvider('custom/p.json', [{tag:'one', type:'direct'}]));
  assert.match(await p.evaluate(() => writes[0]?.text ?? ''), /^# upload=7\n.*"extra":12/s);
});

test('C-P1-06 dirty activation asks before discarding the draft', async t => {
  const p = await screen(t);
  await dirty(p);
  await view(p, 'Overview');
  await p.locator('.sub-card button').first().click();
  assert.match(await p.locator('.modal-box').innerText(), /未保存草稿/);
  assert.equal(await danger(p).count(), 1);
});

test('D-P0-05 skipped activation needs a second confirmation before retry', async t => {
  const p = await screen(t);
  await p.locator('.sub-card button').first().click();
  assert.equal(await danger(p).count(), 1);
  assert.doesNotMatch(await p.locator('.modal-box').innerText(), /未保存草稿/);
  await danger(p).focus();
  await p.keyboard.press('Enter');
  assert.equal(await p.evaluate(() => calls.length), 0);
  await danger(p).click();
  await tick(p);
  assert.equal(await danger(p).count(), 1);
  assert.equal(await p.evaluate(() => calls.length), 1);
  await danger(p).click();
  await tick(p);
  assert.deepEqual(await p.evaluate(() => calls.map(c => [c.name, !!c.opts?.forceSkipCheck])), [['daily.json',false],['daily.json',true]]);
});

test('C-P1-07 save-as collision must wait for overwrite confirmation', async t => {
  const p = await screen(t);
  await p.evaluate(() => AppHeader.onSaveAs());
  await p.locator('.modal-box input').fill('B.json');
  await p.locator('.modal-box .btn-primary').click();
  await tick(p);
  assert.deepEqual([await danger(p).count(), await p.evaluate(() => writes.length)], [1, 0]);
});

test('C-P1-08 array root never reaches writeFile', async t => {
  const p = await screen(t);
  await dirty(p, '[]');
  await p.evaluate(() => AppHeader.onSave());
  await tick(p);
  assert.equal(await p.evaluate(() => writes.length), 0);
});

test('C-P1-09 skipped check is distinct and disappears after editing', async t => {
  const p = await screen(t);
  await view(p, 'Code');
  await p.evaluate(() => CodeTab.onRunCheck());
  await tick(p);
  const skipped = await p.locator('.issue-info', { hasText: '跳过' }).count();
  await p.evaluate(() => CodeTab.onUpdateConfig('{}'));
  await tick(p);
  assert.deepEqual([skipped, await p.evaluate(() => CodeTab.checkResult)], [1, null]);
});

test('C-P1-21 custom companion or unknown backup requires dangerous consent', async t => {
  const p = await screen(t);
  await view(p, 'Code');
  await p.evaluate(() => { void CodeTab.onRestoreBackup('custom_rules_T.json.20261225-123400.111-11.bak'); });
  await tick(p);
  assert.equal(await danger(p).count(), 1);
});

test('W1-C retain quick-fix refusal message', async t => {
  const p = await screen(t);
  await dirty(p, 'null');
  await view(p, 'Overview');
  await p.evaluate(() => OverviewTab.onQuickFix('enable-anticheat'));
  await tick(p);
  assert.match(await p.locator('.toast').innerText(), /已保留原文/);
});

test('W1-C skip redundant CORE write', async t => {
  const p = await screen(t);
  await p.evaluate(() => {
    const env = backend.getEnv;
    backend.getEnv = async () => ({ ...await env(), box4: { proxyMethod:'CORE', rawProxyModeNum:3 } });
    backend.updateBox4Settings = async () => { calls.push('write'); return {ok:true}; };
    return OverviewTab.onRefreshEnv();
  });
  await tick(p);
  await p.evaluate(() => OverviewTab.onQuickFix('set-box4-core-mode'));
  await tick(p);
  assert.equal(await p.evaluate(() => calls.length), 0);
});

test('C-P1-06 Node exact .json ID and normalized profile names both block overwrites', async t => {
  const p = await screen(t);
  await p.getByPlaceholder(/方案名/).fill('daily.json');
  await p.getByRole('button', {name:'另存当前为方案'}).click();
  await tick(p);
  assert.equal(await p.evaluate(() => calls.length), 0);
  assert.match(await p.locator('.toast').innerText(), /已存在/);
});

test('C-P1-09 save-as check belongs to the new file and revision', async t => {
  const p = await screen(t);
  await dirty(p);
  await p.evaluate(() => {
    backend.writeFile = async rel => ({ ok:true, rel, check:{ok:true, skipped:true, output:'no core'} });
    AppHeader.onSaveAs();
  });
  await p.locator('.modal-box input').fill('new.json');
  await p.locator('.modal-box .btn-primary').click();
  await tick(p);
  assert.deepEqual(await p.evaluate(() => [AppHeader.activeConfigFile, CodeTab.checkResult?.skipped, AppHeader.isDirty]), ['new.json', true, false]);
});

test('AS4-P2-04 latest log request wins, failed switch keeps filename and content paired', async t => {
  const p = await screen(t);
  await p.evaluate(() => {
    gate('slow');
    OverviewTab.bridge.readLogs = async (file = 'first') => {
      await pause(file);
      if (file === 'bad') throw new Error('unavailable');
      return { file, content: 'content ' + file, available: ['first', 'slow', 'new', 'bad'] };
    };
  });
  await p.getByText('加载日志', { exact: true }).click();
  const selector = p.getByLabel('日志文件');
  await selector.selectOption('slow');
  await entered(p, 'slow');
  await selector.selectOption('new');
  await p.getByText('content new').waitFor();
  await release(p, 'slow');
  await selector.selectOption('bad');
  await p.getByText(/读取日志失败.*unavailable/).waitFor();
  assert.equal(await selector.inputValue(), 'new');
  assert.equal(await p.locator('.terminal').innerText(), 'content new');
});

test('AS4-P2-06 rejected CodeTab chunk keeps an editable, copyable, exportable draft', async t => {
  const p = await screen(t);
  await p.evaluate(() => {
    window.rejectCode = true;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    HTMLAnchorElement.prototype.click = function () { window.nameOfFile = this.download; };
    URL.createObjectURL = blob => { window.exported = blob.text(); return 'blob:fixture'; };
    navigate('code');
  });
  const area = p.getByLabel('配置源码草稿');
  assert.equal(await area.inputValue(), '{"log":{}}');
  await area.fill('{"dns":{}}');
  await p.getByText('复制草稿', { exact: true }).click();
  await p.getByText('导出草稿', { exact: true }).click();
  assert.deepEqual(await p.evaluate(async () => [AppHeader.isDirty, copied, nameOfFile, await exported]),
    [true, '{"dns":{}}', 'config.json', '{"dns":{}}']);
});

test('AS4-P2-02/05 narrow desktop keeps the badge, actions and sticky sidebar separate', async t => {
  const p = await screen(t);
  for (const sheet of ['styles', 'styles-ui', 'styles-widgets']) {
    await p.addStyleTag({ content: readFileSync('src/' + sheet + '.css', 'utf8') });
  }
  await dirty(p);
  await view(p, 'Overview');
  for (const width of [880, 960, 1024]) {
    await p.setViewportSize({ width, height: 620 });
    for (const lang of ['zh', 'en']) {
      await p.evaluate(lang => {
        if (AppHeader.lang !== lang) AppHeader.onToggleLang();
        window.scrollTo(0, 280);
      }, lang);
      await tick(p);
      assert.deepEqual(await p.evaluate(() => {
        const rect = s => document.querySelector(s).getBoundingClientRect();
        const top = rect('.topbar'), badge = rect('.topbar-brand .badge:last-child');
        const actions = rect('.topbar-actions'), side = rect('.sidebar');
        return [badge.height < 30, badge.right <= actions.left, actions.right <= innerWidth,
          side.top >= top.bottom, document.querySelectorAll('[aria-current=page]').length];
      }), [true, true, true, true, 2], width + ' ' + lang);
    }
  }
});
