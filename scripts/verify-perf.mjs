// First-screen performance budget: LCP / FCP / first meaningful content under desktop and throttled mobile.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createSandbox, waitForServer } from './verify-browser-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 19199;
const BASE = `http://127.0.0.1:${PORT}`;
const RUNS = Number(process.env.PERF_RUNS || 3);

// Budgets (ms) for the median run. Mobile = 390x844, 4x CPU slowdown, Fast 3G.
const PROFILES = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, cpu: 1, net: null, budget: { lcp: 1200, content: 1200 } },
  {
    name: 'mobile-4xcpu-fast3g',
    viewport: { width: 390, height: 844 },
    cpu: 4,
    net: { offline: false, latency: 562.5, downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8, uploadThroughput: (750 * 1024 * 0.9) / 8 },
    budget: { lcp: Number(process.env.PERF_MOBILE_LCP || 2500), content: Number(process.env.PERF_MOBILE_CONTENT || 2500) }
  }
];

const INIT = () => {
  window.__perf = { lcp: 0, lcpEl: '', longTasks: 0, content: 0 };
  // Timestamp the first frame where the overview topology exists (in-page, no harness polling overhead)
  const mo = new MutationObserver(() => {
    if (!window.__perf.content && document.querySelector('.topology-grid')) {
      window.__perf.content = performance.now();
      mo.disconnect();
    }
  });
  mo.observe(document, { childList: true, subtree: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__perf.lcp = e.startTime;
      const el = e.element;
      window.__perf.lcpEl = el ? `${el.tagName.toLowerCase()}.${String(el.className || '').split(' ').join('.')} "${(el.textContent || '').trim().slice(0, 40)}"` : e.url;
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__perf.longTasks += e.duration;
  }).observe({ type: 'longtask', buffered: true });
};

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function measureOnce(browser, prof) {
  const ctx = await browser.newContext({ viewport: prof.viewport });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (prof.net) await cdp.send('Network.emulateNetworkConditions', prof.net);
  if (prof.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });
  await page.addInitScript(INIT);
  const t0 = Date.now();
  await page.goto(BASE, { waitUntil: 'commit' });
  await page.waitForSelector('.topology-grid', { timeout: 60000 });
  await page.waitForTimeout(400);
  // LCP is finalised on first input; a synthetic click on empty canvas freezes it without navigating
  await page.mouse.click(2, prof.viewport.height - 2);
  const m = await page.evaluate(() => {
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0;
    const res = performance.getEntriesByType('resource');
    const js = res.filter((r) => r.name.endsWith('.js'));
    return {
      ...window.__perf,
      fcp,
      jsCount: js.length,
      jsBytes: js.reduce((s, r) => s + (r.encodedBodySize || 0), 0),
      apiCount: res.filter((r) => r.name.includes('/api/')).length
    };
  });
  await ctx.close();
  return { ...m, wall: Date.now() - t0 };
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ missing: run npm run build first');
  const { workDir, boxDir } = createSandbox();
  const srv = spawn(process.execPath, ['server/server.mjs', '--dir', workDir, '--box-root', boxDir, '--port', String(PORT)], { cwd: ROOT, stdio: 'pipe' });
  let browser;
  const failures = [];
  try {
    await waitForServer(`${BASE}/api/env`);
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    for (const prof of PROFILES) {
      const runs = [];
      for (let i = 0; i < RUNS; i++) runs.push(await measureOnce(browser, prof));
      const lcp = median(runs.map((r) => r.lcp));
      const content = median(runs.map((r) => r.content));
      const fcp = median(runs.map((r) => r.fcp));
      const lt = median(runs.map((r) => r.longTasks));
      const r0 = runs[0];
      console.log(`[perf] ${prof.name}: LCP=${lcp.toFixed(0)}ms FCP=${fcp.toFixed(0)}ms content=${content.toFixed(0)}ms longTasks=${lt.toFixed(0)}ms js=${r0.jsCount} files/${(r0.jsBytes / 1024).toFixed(1)}KB api=${r0.apiCount} lcpEl=${r0.lcpEl}`);
      if (lcp > prof.budget.lcp) failures.push(`${prof.name} LCP ${lcp.toFixed(0)}ms > budget ${prof.budget.lcp}ms`);
      if (content > prof.budget.content) failures.push(`${prof.name} first content ${content.toFixed(0)}ms > budget ${prof.budget.content}ms`);
    }
  } finally {
    if (browser) await browser.close();
    srv.kill();
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(boxDir, { recursive: true, force: true });
  }
  if (failures.length) {
    console.error('PERF BUDGET FAILED:\n  ' + failures.join('\n  ') + '\n  -> keep first-screen JS small (lazy-load tabs/heavy modules), avoid serial API waterfalls before first paint');
    process.exit(1);
  }
  console.log('ALL PERF BUDGETS PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
