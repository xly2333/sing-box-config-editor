import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'jsonc-parser';
import { inspectDeslop, settleColors } from './verify-browser-deslop.mjs';
import { clickResponse, dirty, overview, readDraft, verifyProfiles, verifySave } from './verify-browser-safety.mjs';

async function checkOverview(page, snap, addFinding) {
  await page.getByRole('button', { name: '加载日志' }).click();
  const terminal = page.locator('.terminal');
  const filter = page.getByPlaceholder(/按关键词过滤日志/);
  const all = (await terminal.innerText()).trim().split('\n');
  assert.equal(all.length, 3);
  assert.match(all[0], /sing-box started/);
  assert.match(all[1], /sample log line/);
  assert.match(all[2], /mock 429/);
  await filter.fill('429');
  assert.equal((await terminal.innerText()).trim(), all[2], 'Log filter must remove both unrelated lines');
  await filter.fill('');
  assert.equal((await terminal.innerText()).trim(), all.join('\n'));
  await snap(page, '01-desktop-overview-dark.png', 'desktop-overview-dark');

  // Assert desktop topbar stays single-row (<=64px) and never overlaps sidebar top
  const topbarMetrics = await page.evaluate(() => {
    const tb = document.querySelector('.topbar').getBoundingClientRect();
    const sb = document.querySelector('.sidebar').getBoundingClientRect();
    return { tbH: tb.height, tbBottom: tb.bottom, sbTop: sb.top };
  });
  assert.ok(topbarMetrics.tbH > 0, 'Desktop topbar is hidden');
  if (topbarMetrics.tbH > 64) {
    addFinding(`[LAYOUT:topbar] Desktop topbar wrapped to height=${Math.round(topbarMetrics.tbH)}px (>64px)`);
  }
  if (topbarMetrics.sbTop < topbarMetrics.tbBottom - 2) {
    addFinding(`[LAYOUT:sidebar] Sidebar top (${Math.round(topbarMetrics.sbTop)}) overlapped by topbar bottom (${Math.round(topbarMetrics.tbBottom)})`);
  }

  const initial = await readDraft(page);
  await overview(page);
  const fixes = page.getByRole('button', { name: '一键修复' });
  assert.ok(await fixes.count() >= 3, 'Missing fixable fixture issues');
  await fixes.first().click();
  await dirty(page);
  const fixed = await readDraft(page);
  assert.ok(fixed !== initial, 'Quick fix did not change draft');
  await page.getByTitle('Undo (Ctrl+Z)').click();
  await dirty(page, false);
  assert.ok(await readDraft(page) === initial, 'Single undo did not revert quick fix');
  await page.getByTitle('Redo (Ctrl+Y)').click();
  await dirty(page);
  assert.ok(await readDraft(page) === fixed, 'Single redo did not restore quick fix');
  await overview(page);
  const refresh = page.getByRole('button', { name: '刷新状态' });
  const [response, backups] = await Promise.all([
    clickResponse(page, refresh, '/api/env', 'GET'),
    page.waitForResponse(res => new URL(res.url()).pathname === '/api/backups')
  ]);
  assert.ok(response.ok() && backups.ok());
  await dirty(page);
  assert.ok(await readDraft(page) === fixed, 'Refresh lost dirty draft');
  await overview(page);
}

async function checkRouting(page, workDir, snap) {
  await page.locator('.topology-stage', { hasText: '嗅探与 DNS' }).click();
  await page.locator('.segmented button', { hasText: 'proxy' }).click();
  const domain = 'prove-e2e.example';
  const source = () => fs.readFileSync(path.join(workDir, 'source', 'proxy.json'), 'utf8');
  assert.ok(!source().includes(domain));
  await page.locator('textarea[placeholder*="DOMAIN-SUFFIX"]').fill('DOMAIN-SUFFIX,' + domain + ',Proxy');
  const chip = page.locator('.chip', { hasText: domain });
  const add = await clickResponse(page, page.getByRole('button', { name: '添加并生效' }), '/api/fs/write');
  assert.ok(add.ok());
  await chip.waitFor();
  assert.ok(source().includes(domain), 'Rule did not persist');
  const remove = await clickResponse(page, chip.locator('button'), '/api/fs/write');
  assert.ok(remove.ok());
  await chip.waitFor({ state: 'detached' });
  assert.ok(!source().includes(domain), 'Deleted rule still on disk');
  await snap(page, '02-desktop-rules-dark.png', 'desktop-rules-dark');
  await page.locator('.subnav-pill', { hasText: '命中模拟器' }).click();
  await page.getByRole('button', { name: '5 类场景矩阵自检' }).click();
  await page.locator('.data-table').waitFor();
  assert.equal(await page.locator('.data-table tbody tr').count(), 5);
  await snap(page, '03-desktop-rules-matrix-dark.png', 'desktop-rules-matrix-dark');
}

async function checkNodes(page, snap, addFinding) {
  await page.locator('.sidebar .nav-btn', { hasText: '节点订阅' }).click();
  await page.waitForSelector('.subnav-bar >> text=策略组');
  const card = page.locator('.card', { hasText: '内联出站节点（outbounds 直写节点）' });
  const tags = card.locator('.sub-card strong');
  const flagged = ['🇸🇬 新加坡内联 01', '🇯🇵 日本内联 02'];
  const clean = ['新加坡内联 01', '日本内联 02'];
  const members = page.locator('.chip.mono > span');
  await tags.first().waitFor();
  assert.deepEqual(await tags.allTextContents(), flagged);
  assert.ok((await members.allTextContents()).includes(flagged[0]), 'Missing flagged selector reference');
  await card.getByRole('button', { name: '去国旗' }).click();
  assert.deepEqual(await tags.allTextContents(), clean, 'Flags were not stripped from exact node tags');
  const refs = await members.allTextContents();
  assert.ok(refs.includes(clean[0]) && !refs.includes(flagged[0]), 'Selector reference not renamed');
  await snap(page, '04-desktop-providers-dark.png', 'desktop-providers-dark');

  // Open AddGroupModal -> assert opaque background + Escape dismiss
  await page.getByRole('button', { name: /新建策略组/ }).click();
  await page.waitForSelector('.modal-box');
  const modalAlpha = await page.evaluate(() => {
    const el = document.querySelector('.modal-box');
    if (!el) return 0;
    const m = /rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/.exec(getComputedStyle(el).backgroundColor);
    return m ? (m[1] !== undefined ? Number(m[1]) : 1) : 0;
  });
  if (modalAlpha < 0.95) addFinding(`[LAYOUT:modal] Modal background alpha=${modalAlpha} (<0.95)`);
  await snap(page, '05-desktop-modal-add-group.png', 'desktop-modal-add-group');
  await page.keyboard.press('Escape');
  await page.locator('.modal-box').waitFor({ state: 'hidden' });
  const text = await readDraft(page);
  const { outbounds } = parse(text);
  assert.ok(flagged.every(tag => !text.includes(tag)), 'Stale flag in JSONC');
  assert.ok(clean.every(tag => outbounds.some(node => node.tag === tag)));
  assert.ok(outbounds.find(node => node.tag === '📦 sing-box').outbounds.includes(clean[0]));
}

async function checkFeatures(page, boxDir, snap) {
  await page.locator('.sidebar .nav-btn', { hasText: '特性' }).click();
  await page.waitForSelector('.subnav-bar >> text=IPv6 与入站');
  const csv = page.getByPlaceholder('100.64.0.0/10, fd7a:115c:a1e0::/48', { exact: true });
  await csv.waitFor();
  const prev = await csv.inputValue();
  assert.ok(prev.includes('100.64.0.0/10'));
  await csv.fill(prev + ', ');
  assert.equal(await csv.inputValue(), prev + ', ', 'CsvInput swallowed trailing comma');
  await csv.fill(prev);
  await csv.blur();
  await page.getByRole('button', { name: 'cnip', exact: true }).click();
  const before = await readDraft(page);
  const ebpf = parse(before).inbounds.find(i => i.type === 'ebpf');
  assert.ok(ebpf.local.bypass_rule_set.includes('cnip'));
  await page.locator('.sidebar .nav-btn', { hasText: '特性' }).click();
  await dirty(page);
  await page.locator('select', { has: page.locator('option[value="3"]') }).selectOption('3');
  const update = page.getByRole('button', { name: '保存 tproxy.conf 设置' });
  const response = await clickResponse(page, update, '/api/box4/update');
  assert.ok(response.ok());
  await update.waitFor();
  assert.match(fs.readFileSync(path.join(boxDir, 'scripts', 'tproxy.conf'), 'utf8'), /^PROXY_MODE=3$/m);
  await dirty(page);
  await snap(page, '06-desktop-features-dark.png', 'desktop-features-dark');
  await page.locator('.subnav-pill', { hasText: 'JSONC 树' }).click();
  const tree = page.locator('.json-node').first();
  const unrelated = tree.getByRole('button', { name: /^inbounds/ });
  await unrelated.waitFor();
  await page.getByPlaceholder(/搜索键名或值/).fill('urltest_unified_delay');
  await tree.getByText('urltest_unified_delay', { exact: true }).waitFor();
  assert.equal(await tree.locator('.rule-row:visible').count(), 1);
  assert.ok(!await unrelated.isVisible(), 'Tree search kept unrelated nodes');
  await snap(page, '07-desktop-jsontree-dark.png', 'desktop-jsontree-dark');
  assert.ok(await readDraft(page) === before, 'Saving tproxy.conf changed config.json draft');
}

async function checkSelection(page, start, end) {
  const selection = await page.locator('.code-editor-area').evaluate(el =>
    [el === document.activeElement, el.selectionStart, el.selectionEnd]);
  assert.deepEqual(selection, [true, start, end], 'Editor focus or selection is incorrect');
}

async function checkCode(page, snap) {
  const text = await page.locator('.code-editor-area').inputValue();
  await page.getByPlaceholder('搜索源码关键词…').fill('fakeip');
  await page.getByRole('button', { name: '↓' }).click();
  const match = text.toLowerCase().indexOf('fakeip');
  assert.ok(match >= 0);
  await checkSelection(page, match, match + 'fakeip'.length);
  await page.getByPlaceholder('行号').fill('20');
  await page.getByRole('button', { name: '跳行' }).click();
  const lines = text.split('\n');
  const offset = lines.slice(0, 19).join('\n').length + 1;
  await checkSelection(page, offset, offset + lines[19].length);
  await page.locator('.segmented button', { hasText: '变更 Diff' }).click();
  await page.locator('.diff-row').first().waitFor();
  await snap(page, '08-desktop-code-diff-dark.png', 'desktop-code-diff-dark');
  await page.locator('.segmented button', { hasText: '编辑源码' }).click();
  await page.locator('.code-gutter').waitFor();
  for (const theme of ['dark', 'light']) {
    for (const accent of ['default', 'blue', 'sage', 'amber']) {
      await page.waitForFunction(([mode, color]) => {
        const { theme, accent = 'default' } = document.documentElement.dataset;
        return theme === mode && accent === color;
      }, [theme, accent]);
      await settleColors(page);
      const { violations, minimum, counts } = await inspectDeslop(page);
      assert.deepEqual(violations, [], theme + '/' + accent);
      assert.ok(counts.primary >= 2 && counts.gutter && counts.card);
      console.log('[contrast] ' + theme + '/' + accent + ' min=' + minimum.toFixed(2) + ':1');
      await page.getByTitle(/切换强调色/).click();
    }
    await page.getByTitle(/切换深浅主题/).click();
  }
}

export async function desktopFlows(page, target, state, snap) {
  const addFinding = msg => state.addFinding(msg);
  await checkOverview(page, snap, addFinding);
  await checkRouting(page, target.workDir, snap);
  await checkNodes(page, snap, addFinding);
  await checkFeatures(page, target.boxDir, snap);
  await checkCode(page, snap);
  await verifySave(page, target);
  await verifyProfiles(page, target, state, snap);
  await page.getByTitle(/切换深浅主题/).click();
  await page.getByTitle(/切换中英导航/).click();
  await page.locator('html[data-theme=light] .topbar-title', { hasText: 'Config Editor' }).waitFor();
  await snap(page, '09-desktop-overview-light-en.png', 'desktop-overview-light-en');
}
