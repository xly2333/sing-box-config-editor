import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, VERSION, withPage, withServer, withVerification } from './verify-browser-sandbox.mjs';
import { attachPageMonitors, runMeasurementSelfTest, snapAndMeasure } from './verify-browser-fixtures.mjs';
import { desktopFlows } from './verify-browser-flows.mjs';

const SHOT_DIR = path.resolve(process.env.VERIFY_SCREENSHOT_DIR || path.join(ROOT, 'verify-screenshots'));
const desktop = { width: 1440, height: 900 };
const mobile = { width: 390, height: 844 };

async function openEditor(page, target, state) {
  attachPageMonitors(page, state);
  await page.goto(target.baseUrl, { waitUntil: 'networkidle' });
  await page.locator('.topology-grid').waitFor();
  await page.locator('.topbar-brand .badge-sky').waitFor();
  const field = page.locator('.field', { hasText: '工作目录' }).locator('input');
  assert.ok(await field.inputValue() === target.workDir, 'Unexpected browser workspace');
  assert.equal(await page.locator('.topbar-select').inputValue(), 'config.json');
}

async function mobileFlows(page, snap) {
  await page.locator('.bottom-nav').waitFor();
  await snap(page, '10-mobile-overview-dark.png', 'mobile-overview-dark');
  for (const [tab, selector, label] of [
    ['分流', '.subnav-bar', '11-mobile-rules-dark'],
    ['节点订阅', '.subnav-bar >> text=策略组', '12-mobile-providers-dark'],
    ['特性', '.subnav-bar >> text=IPv6 与入站', '13-mobile-features-dark'],
    ['源码', '.code-editor-area', '14-mobile-code-light']
  ]) {
    await page.locator('.bottom-nav .nav-btn', { hasText: tab }).click();
    await page.waitForSelector(selector);
    if (label.endsWith('light')) {
      await page.getByTitle(/切换深浅主题/).click();
      await page.locator('html[data-theme=light] .code-gutter').waitFor();
    }
    await snap(page, label + '.png', label);
  }
}

function report(state) {
  const { findings, shots, pageErrors, nativeDialogs, expectedSkip } = state;
  // Only the exact 409 whose JSON was verified in the activation flow is expected.
  assert.ok(expectedSkip && state.badResponses.includes(expectedSkip));
  const http = state.badResponses.filter(res => res !== expectedSkip).map(res => res.status() + ' ' + new URL(res.url()).pathname);
  const errors = [...state.consoleErrors];
  const skip = errors.findIndex(e => e.url === expectedSkip.url() && /^Failed to load resource:.*\b409\b/.test(e.text));
  if (skip >= 0) errors.splice(skip, 1);
  console.log('\n=== REAL BROWSER VERIFICATION REPORT ===');
  console.log('Screenshots saved (' + shots.length + '): ' + SHOT_DIR);
  const groups = {
    'Console errors': errors.map(e => e.text),
    'Uncaught pageerrors': pageErrors,
    'Native dialogs': nativeDialogs,
    'Unexpected HTTP >=400': http,
    'Functional/Layout findings': findings
  };
  for (const [title, list] of Object.entries(groups)) {
    console.log(title + ': ' + list.length);
    for (const message of list) console.error('  ', message);
  }
  assert.ok(new Set(shots).size >= 15, 'Missing screenshot coverage');
  if (Object.values(groups).some(list => list.length)) throw new Error('Browser verification failed');
  console.log('ALL REAL-BROWSER E2E & LAYOUT CHECKS PASSED!');
}

async function runSuite() {
  // Only overwrite known shots. Never purge unrelated PNGs or archived comparisons.
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const state = {
    findings: [], consoleErrors: [], pageErrors: [], nativeDialogs: [], badResponses: [], shots: [],
    addFinding(msg) { this.findings.push(msg); console.error('[FINDING]', msg); }
  };
  const snap = (page, file, label) => snapAndMeasure(page, SHOT_DIR, file, label, state);
  await withVerification(async (browser, sandbox) => {
    await withServer(sandbox, 'node-portable', async target => {
      await withPage(browser, desktop, async page => {
        await openEditor(page, target, state);
        await runMeasurementSelfTest(page);
        await desktopFlows(page, target, state, snap);
      });
      await withPage(browser, mobile, async page => {
        await openEditor(page, target, state);
        await mobileFlows(page, snap);
      });
    });
    await withServer(sandbox, 'sb-edit-go', target => withPage(browser, desktop, async page => {
      await openEditor(page, target, state);
      assert.equal(await page.locator('.topbar-version').innerText(), VERSION);
      await snap(page, '15-desktop-go-binary.png', 'desktop-go-binary');
    }));
  });
  report(state);
}

runSuite().catch(error => { console.error('FATAL:', error); process.exitCode = 1; });
