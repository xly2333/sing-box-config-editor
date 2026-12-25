import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  attachPageMonitors,
  createSandbox,
  runMeasurementSelfTest,
  snapAndMeasure,
  waitForServer
} from './verify-browser-fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'verify-screenshots');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

async function runSuite() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Only remove top-level PNGs so archived subdirectories (e.g. before/) remain intact
  for (const name of fs.readdirSync(SHOT_DIR)) {
    if (name.endsWith('.png')) fs.rmSync(path.join(SHOT_DIR, name), { force: true });
  }

  const { workDir, boxDir } = createSandbox();
  const port = 19198;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ['server/server.mjs', '--dir', workDir, '--box-root', boxDir, '--port', String(port)], {
    cwd: ROOT,
    stdio: 'pipe'
  });

  const state = {
    findings: [],
    consoleErrors: [],
    pageErrors: [],
    nativeDialogs: [],
    badResponses: [],
    shots: [],
    addFinding(msg) { this.findings.push(msg); console.log('  [FINDING_LIVE]', msg); }
  };
  const { findings, consoleErrors, pageErrors, nativeDialogs, badResponses, shots } = state;
  const addFinding = (msg) => state.addFinding(msg);
  const attachMonitors = (p) => attachPageMonitors(p, state);
  const snap = (p, file, label) => snapAndMeasure(p, SHOT_DIR, file, label, state);

  let browser;
  try {
    await waitForServer(`${baseUrl}/api/env`);
    browser = await chromium.launch({ channel: 'msedge', headless: true });

    // === 1. DESKTOP 1440x900 (Dark, ZH) ===
    const ctxDesktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, bypassCSP: false });
    const page = await ctxDesktop.newPage();
    attachMonitors(page);
    await page.route('**/*', (route) => {
      route.continue({ headers: { ...route.request().headers(), 'cache-control': 'no-cache' } });
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('.topology-grid');
    await runMeasurementSelfTest(page);

    // Load logs & test filter
    await page.getByRole('button', { name: '加载日志' }).click();
    await page.waitForSelector('.terminal');
    await page.getByPlaceholder(/按关键词过滤日志/).fill('429');
    const filteredLog = await page.locator('.terminal').first().innerText();
    if (!filteredLog.includes('mock 429')) addFinding('[Overview] Log filter did not display matching 429 line');
    await page.getByPlaceholder(/按关键词过滤日志/).fill('');

    await snap(page, '01-desktop-overview-dark.png', 'desktop-overview-dark');

    // Assert desktop topbar stays single-row (<=64px) and never overlaps sidebar top
    const topbarMetrics = await page.evaluate(() => {
      const tb = document.querySelector('.topbar')?.getBoundingClientRect();
      const sb = document.querySelector('.sidebar')?.getBoundingClientRect();
      return { tbH: tb?.height || 0, tbBottom: tb?.bottom || 0, sbTop: sb?.top || 0 };
    });
    if (topbarMetrics.tbH > 64) {
      addFinding(`[LAYOUT:topbar] Desktop topbar wrapped to height=${Math.round(topbarMetrics.tbH)}px (>64px)`);
    }
    if (topbarMetrics.sbTop < topbarMetrics.tbBottom - 2) {
      addFinding(`[LAYOUT:sidebar] Sidebar top (${Math.round(topbarMetrics.sbTop)}) overlapped by topbar bottom (${Math.round(topbarMetrics.tbBottom)})`);
    }

    // Check Undo / Redo (single click undo must revert single edit!)
    const fixBtns = page.getByRole('button', { name: '一键修复' });
    const initIssueCount = await fixBtns.count();
    if (initIssueCount < 3) addFinding(`[Overview] Expected >=3 fixable issues on fixture, got ${initIssueCount}`);
    const issueRows = page.locator('.issue-item');
    const folded = await issueRows.count();
    await page.getByRole('button', { name: /显示其余/ }).click();
    if (folded !== 5 || (await issueRows.count()) <= folded) addFinding(`[Overview] Issue list fold/expand broken (${folded} -> ${await issueRows.count()})`);
    await fixBtns.first().click();
    await page.waitForTimeout(200);
    if (!(await page.locator('.topbar .badge-amber', { hasText: '未保存' }).isVisible())) {
      addFinding('[Topbar] Dirty badge did not appear after Quick Fix');
    }

    await page.getByTitle('Undo (Ctrl+Z)').click();
    await page.waitForTimeout(200);
    if (await page.locator('.topbar .badge-amber', { hasText: '未保存' }).isVisible()) {
      addFinding('[Undo/Redo] Single click Undo did not revert single Quick Fix!');
    }

    await page.getByTitle('Redo (Ctrl+Y)').click();
    await page.waitForTimeout(200);
    if (!(await page.locator('.topbar .badge-amber', { hasText: '未保存' }).isVisible())) {
      addFinding('[Undo/Redo] Single click Redo did not reapply Quick Fix!');
    }

    // Clicking "刷新状态" while dirty must preserve unsaved edits
    await page.getByRole('button', { name: '刷新状态' }).click();
    await page.waitForTimeout(300);
    if (!(await page.locator('.topbar .badge-amber', { hasText: '未保存' }).isVisible())) {
      addFinding('[BUG:Overview] Clicking "刷新状态" while dirty wiped unsaved edits!');
      await page.getByRole('button', { name: '一键修复' }).first().click();
      await page.waitForTimeout(200);
    }

    // Profiles CRUD via DialogProvider (including Enter-guard on danger modal!)
    await page.getByPlaceholder(/方案名/).fill('e2e-profile');
    await page.getByRole('button', { name: '另存当前为方案' }).click();
    await page.waitForSelector('.sub-card >> text=e2e-profile');
    await page.locator('.sub-card', { hasText: 'e2e-profile' }).getByRole('button', { name: '重命名' }).click();
    await page.waitForSelector('.modal-box input');
    await page.locator('.modal-box input').fill('e2e-profile-renamed');
    await page.locator('.modal-box').getByRole('button', { name: '确定' }).click();
    await page.waitForSelector('.sub-card >> text=e2e-profile-renamed');
    await page.locator('.sub-card', { hasText: 'e2e-profile-renamed' }).getByRole('button', { name: '删除' }).click();
    await page.waitForSelector('.modal-box');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    if (!(await page.locator('.modal-box').isVisible())) {
      addFinding('[DialogProvider] Danger confirm modal auto-confirmed on Enter key!');
    } else {
      await page.locator('.modal-box').getByRole('button', { name: '确认删除' }).click();
      await page.waitForTimeout(200);
    }

    // Click Topology stage -> navigates to Routing tab
    await page.locator('.topology-stage', { hasText: '嗅探与 DNS' }).click();
    await page.waitForSelector('.subnav-bar');

    // === 2. ROUTING TAB ===
    await page.locator('.segmented button', { hasText: 'proxy' }).click();
    await page.locator('textarea[placeholder*="DOMAIN-SUFFIX"]').fill('DOMAIN-SUFFIX,prove-e2e.example,Proxy');
    await page.getByRole('button', { name: '添加并生效' }).click();
    await page.waitForSelector('.chip >> text=prove-e2e.example');
    if (!fs.readFileSync(path.join(workDir, 'source', 'proxy.json'), 'utf8').includes('prove-e2e.example')) {
      addFinding('[RulesTab] Added local rule did not persist to source/proxy.json');
    }
    await page.locator('.chip', { hasText: 'prove-e2e.example' }).locator('button').click();
    await page.waitForTimeout(250);
    if (fs.readFileSync(path.join(workDir, 'source', 'proxy.json'), 'utf8').includes('prove-e2e.example')) {
      addFinding('[RulesTab] Deleted local rule still present in source/proxy.json');
    }
    await snap(page, '02-desktop-rules-dark.png', 'desktop-rules-dark');

    // Simulator + 5-scenario matrix
    await page.locator('.subnav-pill', { hasText: '命中模拟器' }).click();
    await page.getByRole('button', { name: '5 类场景矩阵自检' }).click();
    await page.waitForSelector('.data-table');
    await snap(page, '03-desktop-rules-matrix-dark.png', 'desktop-rules-matrix-dark');

    // === 3. PROXIES TAB ===
    await page.locator('.sidebar .nav-btn', { hasText: '节点订阅' }).click();
    await page.waitForSelector('.subnav-bar >> text=策略组');

    // Batch operator C1 regression: strip-flag must rename inline node AND keep reference in 📦 sing-box
    const stripFlagBtn = page.locator('.card', { hasText: '内联出站节点' }).getByRole('button', { name: '去国旗' });
    await stripFlagBtn.click();
    await page.waitForTimeout(200);
    const hasUpdatedChild = await page.locator('.chip', { hasText: '新加坡内联 01' }).first().isVisible();
    if (!hasUpdatedChild) {
      addFinding('[C1:NodesWorkspace] Batch strip-flag did not propagate renamed inline node into strategy group!');
    }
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
    await page.waitForTimeout(150);
    if (await page.locator('.modal-box').isVisible()) {
      addFinding('[Modal] Pressing Escape did not dismiss AddGroupModal');
      await page.locator('.modal-box button', { hasText: '取消' }).click();
    }

    // === 4. FEATURES TAB ===
    await page.locator('.sidebar .nav-btn', { hasText: '特性' }).click();
    await page.waitForSelector('.subnav-bar >> text=IPv6 与入站');

    // C4 CsvInput regression: typing comma in bypass_exclude should NOT be swallowed
    const exclInput = page.locator('input[placeholder="100.64.0.0/10, fd7a:115c:a1e0::/48"]').first();
    if (await exclInput.isVisible()) {
      const prevVal = await exclInput.inputValue();
      await exclInput.fill(`${prevVal}, `);
      if (!(await exclInput.inputValue()).endsWith(', ')) {
        addFinding('[C4:InboundsManager] CsvInput swallowed trailing comma while typing!');
      }
      await exclInput.fill(prevVal);
      await exclInput.blur();
    }

    const cnipBtn = page.getByRole('button', { name: '+ cnip' });
    if (await cnipBtn.isVisible()) {
      await cnipBtn.click();
      await page.waitForTimeout(200);
    }

    const dirtyBeforeBox4 = await page.locator('.topbar .badge-amber', { hasText: '未保存' }).isVisible();
    await page.locator('select', { has: page.locator('option[value="3"]') }).selectOption('3');
    await page.getByRole('button', { name: '保存 tproxy.conf 设置' }).click();
    await page.waitForTimeout(400);
    if (!fs.readFileSync(path.join(boxDir, 'scripts', 'tproxy.conf'), 'utf8').includes('PROXY_MODE=3')) {
      addFinding('[FeaturesTab] Saving tproxy.conf did not write PROXY_MODE=3 to disk');
    }
    if (dirtyBeforeBox4 && !(await page.locator('.topbar .badge-amber', { hasText: '未保存' }).isVisible())) {
      addFinding('[BUG:FeaturesTab] Saving tproxy.conf wiped unsaved config.json edits!');
    }
    await snap(page, '06-desktop-features-dark.png', 'desktop-features-dark');

    // JSONC Tree search & toggle
    await page.locator('.subnav-pill', { hasText: 'JSONC 树' }).click();
    await page.getByPlaceholder(/搜索键名或值/).fill('urltest_unified_delay');
    await page.waitForTimeout(200);
    await snap(page, '07-desktop-jsontree-dark.png', 'desktop-jsontree-dark');

    // === 5. CODE TAB ===
    await page.locator('.sidebar .nav-btn', { hasText: '源码' }).click();
    await page.waitForSelector('.code-editor-area');

    await page.getByPlaceholder('搜索源码关键词…').fill('fakeip');
    await page.waitForTimeout(150);
    await page.getByRole('button', { name: '↓' }).click();
    await page.getByPlaceholder('行号').fill('20');
    await page.waitForTimeout(150);
    const jumpBtn = page.getByRole('button', { name: '跳行' });
    if (await jumpBtn.isDisabled()) addFinding('[CodeTab] Jump-line button stayed disabled');
    else await jumpBtn.click();

    await page.locator('.segmented button', { hasText: '变更 Diff' }).click();
    await page.waitForSelector('.diff-view');
    await snap(page, '08-desktop-code-diff-dark.png', 'desktop-code-diff-dark');

    // Save config & verify disk persistence (comments + LF + no BOM + backup)
    await page.locator('.segmented button', { hasText: '编辑源码' }).click();
    const saveBtn = page.locator('.topbar button.btn-primary');
    if (await saveBtn.isEnabled()) {
      await saveBtn.click();
      await page.waitForTimeout(400);
    }
    const savedBytes = fs.readFileSync(path.join(workDir, 'config.json'));
    const savedStr = savedBytes.toString('utf8');
    if (savedBytes[0] === 0xef && savedBytes[1] === 0xbb) addFinding('[CodeTab] Saved config.json contains UTF-8 BOM');
    if (savedBytes.includes(0x0d)) addFinding('[CodeTab] Saved config.json contains CRLF');
    if (!savedStr.includes('【保留DNS内行注释】') || !savedStr.includes('【保留路由内行注释】')) {
      addFinding('[CodeTab] Lossless save lost Chinese inline comments!');
    }
    const backupFiles = fs.existsSync(path.join(workDir, '.editor-backups')) ? fs.readdirSync(path.join(workDir, '.editor-backups')) : [];
    if (backupFiles.length === 0) addFinding('[CodeTab] Save did not create backup in .editor-backups/');

    // Companion backup confirmation modal check
    const companionRow = page.locator('.stat-box', { hasText: '伴生规则备份' }).first();
    if (await companionRow.isVisible()) {
      await companionRow.getByRole('button', { name: '载入草稿' }).click();
      await page.waitForSelector('.modal-box');
      if (!(await page.locator('.modal-box .card-title').innerText()).includes('非主配置备份')) {
        addFinding('[CodeTab] Restoring source_*.bak did not display safety warning modal');
      }
      await page.locator('.modal-box button', { hasText: '取消' }).click();
      await page.waitForTimeout(150);
    }

    // Syntax error test -> Save must be blocked
    const origEditorVal = await page.locator('.code-editor-area').inputValue();
    await page.locator('.code-editor-area').fill('{ "broken": ');
    await page.waitForTimeout(200);
    if (!(await page.locator('.badge-rose', { hasText: '语法错误' }).isVisible())) {
      addFinding('[CodeTab] Syntax error badge did not appear for broken JSONC');
    }
    await page.locator('.topbar button.btn-primary').click();
    await page.waitForTimeout(250);
    if (fs.readFileSync(path.join(workDir, 'config.json'), 'utf8').includes('"broken"')) {
      addFinding('[CodeTab] Broken JSONC was written to disk!');
    }
    await page.getByRole('button', { name: '撤销未保存改动' }).click();
    await page.waitForTimeout(200);
    if ((await page.locator('.code-editor-area').inputValue()) !== origEditorVal) {
      addFinding('[CodeTab] Reset draft did not restore saved content');
    }

    // === 6. LIGHT THEME + ENGLISH TOGGLE (Desktop 1440x900) ===
    await page.locator('.sidebar .nav-btn', { hasText: '总览' }).click();
    await page.waitForSelector('.topology-grid');
    await page.getByTitle(/切换深浅主题|Toggle light\/dark/).click();
    await page.getByTitle(/切换中英导航/).click();
    await page.waitForTimeout(250);
    await snap(page, '09-desktop-overview-light-en.png', 'desktop-overview-light-en');
    await page.getByTitle(/切换中英导航/).click();
    await page.getByTitle(/切换深浅主题|Toggle light\/dark/).click();
    await ctxDesktop.close();

    // === 7. MOBILE 390x844 (Dark & Light) ===
    const ctxMobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mPage = await ctxMobile.newPage();
    attachMonitors(mPage);
    await mPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await mPage.waitForSelector('.bottom-nav');
    await snap(mPage, '10-mobile-overview-dark.png', 'mobile-overview-dark');
    for (const [tabTxt, waitSel, shotFile, shotLabel] of [
      ['分流', '.subnav-bar', '11-mobile-rules-dark.png', 'mobile-rules-dark'],
      ['节点订阅', '.subnav-bar >> text=策略组', '12-mobile-providers-dark.png', 'mobile-providers-dark'],
      ['特性', '.subnav-bar >> text=IPv6 与入站', '13-mobile-features-dark.png', 'mobile-features-dark'],
      ['源码', '.code-editor-area', '14-mobile-code-light.png', 'mobile-code-light']
    ]) {
      await mPage.locator('.bottom-nav .nav-btn', { hasText: tabTxt }).click();
      await mPage.waitForSelector(waitSel);
      if (shotFile.includes('light')) {
        await mPage.getByTitle(/切换深浅主题|Toggle light\/dark/).click();
        await mPage.waitForTimeout(200);
      }
      await snap(mPage, shotFile, shotLabel);
    }
    await ctxMobile.close();

    // === 8. REAL GO BINARY (dist-go/sing-box-edit.exe) SMOKE ===
    const goExe = path.join(ROOT, 'dist-go', 'sing-box-edit.exe');
    if (fs.existsSync(goExe)) {
      const goPort = 19197;
      const goUrl = `http://127.0.0.1:${goPort}`;
      const goProc = spawn(goExe, ['--dir', workDir, '--box-root', boxDir, '--port', String(goPort), '--no-open'], {
        cwd: ROOT,
        stdio: 'pipe'
      });
      try {
        await waitForServer(`${goUrl}/api/env`);
        const ctxGo = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const gPage = await ctxGo.newPage();
        attachMonitors(gPage);
        await gPage.goto(goUrl, { waitUntil: 'networkidle' });
        await gPage.waitForSelector('.topology-grid');
        const envText = await gPage.locator('.topbar').innerText();
        if (!envText.includes(`v${PKG_VERSION}`) || envText.includes(`vv${PKG_VERSION}`)) {
          addFinding(`[GoBinary] Topbar version badge invalid: expected v${PKG_VERSION}`);
        }
        await snap(gPage, '15-desktop-go-binary.png', 'desktop-go-binary');
        await ctxGo.close();
      } finally {
        goProc.kill();
      }
    }

    console.log('\n=== REAL BROWSER VERIFICATION REPORT ===');
    console.log(`Screenshots saved (${shots.length}): ${SHOT_DIR}`);
    console.log(`Console errors: ${consoleErrors.length}`);
    console.log(`Uncaught pageerrors: ${pageErrors.length}`);
    console.log(`Native confirm/prompt dialogs: ${nativeDialogs.length}`);
    console.log(`HTTP >=400 responses: ${badResponses.length}`);
    console.log(`Functional/Layout findings: ${findings.length}`);
    for (const c of consoleErrors) console.log('  [CONSOLE_ERR]', c);
    for (const p of pageErrors) console.log('  [PAGE_ERR]', p);
    for (const d of nativeDialogs) console.log('  [NATIVE_DIALOG]', d);
    for (const r of badResponses) console.log('  [HTTP_ERR]', r);
    for (const f of findings) console.log('  [FINDING]', f);

    if (consoleErrors.length || pageErrors.length || nativeDialogs.length || badResponses.length || findings.length) {
      process.exitCode = 1;
    } else {
      console.log('ALL REAL-BROWSER E2E & LAYOUT CHECKS PASSED!');
    }
  } finally {
    if (browser) await browser.close();
    srv.kill();
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(boxDir, { recursive: true, force: true });
  }
}

runSuite().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
