// First-screen budgets for the real HTTP fixture, with a fresh context per sample.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SAMPLE_CONFIG, checkIdentity, withPage, withServer, withVerification } from './verify-browser-sandbox.mjs';

import { positive, sampleCount, validateSample } from './verify-perf-guards.mjs';

// Budgets (ms) for the median run. Mobile = 390x844, 4x CPU slowdown, Fast 3G.
const PROFILES = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, cpu: 1, net: null, budget: { lcp: 1200, content: 1200 } },
  {
    name: 'mobile-4xcpu-fast3g',
    viewport: { width: 390, height: 844 },
    cpu: 4,
    net: { offline: false, latency: 562.5, downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8, uploadThroughput: (750 * 1024 * 0.9) / 8 },
    budget: { lcp: positive('PERF_MOBILE_LCP', 2500), content: positive('PERF_MOBILE_CONTENT', 2500) }
  }
];

const INIT = () => {
  window.__perf = { lcp: 0, entries: 0, lcpEl: '', longTasks: 0, content: 0 };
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
      if (e.entryType !== 'largest-contentful-paint') continue;
      window.__perf.entries++;
      window.__perf.lcp = e.startTime;
      const el = e.element;
      window.__perf.lcpEl = el ? `${el.tagName.toLowerCase()}.${String(el.className || '').split(' ').join('.')}` : 'resource';
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__perf.longTasks += e.duration;
  }).observe({ type: 'longtask', buffered: true });
};

function median(xs) {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function measureOnce(page, ctx, prof, target) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (prof.net) await cdp.send('Network.emulateNetworkConditions', prof.net);
  if (prof.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });
  await page.addInitScript(INIT);
  const [env, config] = await Promise.all([
    page.waitForResponse(target.baseUrl + '/api/env', { timeout: 60000 }),
    page.waitForResponse(target.baseUrl + '/api/fs/read?rel=config.json', { timeout: 60000 }),
    page.goto(target.baseUrl, { waitUntil: 'commit' })
  ]);
  if (env.status() !== 200 || config.status() !== 200) throw new Error('Failed to load HTTP fixture');
  checkIdentity(await env.json(), target);
  const payload = await config.json();
  if (payload?.rel !== 'config.json' || payload.content !== SAMPLE_CONFIG) throw new Error('Wrong config.json response');
  await page.waitForSelector('.topology-grid', { timeout: 60000 });
  // Give later candidates a chance to paint and never freeze LCP before its first delivery.
  await page.waitForTimeout(400);
  try {
    await page.waitForFunction(() => window.__perf?.entries > 0, null, { timeout: 3000 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    throw new Error(prof.name + ': missing LCP entries before first input');
  }
  // LCP is finalised on first input; a synthetic click on empty canvas freezes it without navigating
  await page.mouse.click(2, prof.viewport.height - 2);
  return page.evaluate(() => {
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0;
    const res = performance.getEntriesByType('resource');
    const js = res.filter((r) => r.name.endsWith('.js'));
    return {
      ...window.__perf,
      workDir: document.querySelector('.field input.input.mono.flex-1')?.value,
      http: !!document.querySelector('.topbar-brand .badge-sky'),
      topology: document.querySelector('.topology-grid')?.innerText,
      fcp,
      jsCount: js.length,
      jsBytes: js.reduce((s, r) => s + (r.encodedBodySize || 0), 0),
      apiCount: res.filter((r) => r.name.includes('/api/')).length
    };
  });
}

async function measureProfile(browser, prof, target, count, failures) {
  const runs = [];
  for (let i = 1; i <= count; i++) {
    const m = await withPage(browser, prof.viewport, (page, ctx) => measureOnce(page, ctx, prof, target));
    const id = prof.name + ' run ' + i + '/' + count;
    validateSample(m, id, target);
    console.log(`[perf] ${id} LCP=${m.lcp.toFixed(1)}ms (${m.entries} entries) FCP=${m.fcp.toFixed(1)}ms content=${m.content.toFixed(1)}ms lcpEl=${m.lcpEl}`);
    runs.push(m);
  }
  const med = key => median(runs.map(r => r[key]));
  const metrics = ['lcp', 'fcp', 'content', 'longTasks'].map(key => key + '=' + med(key).toFixed(1) + 'ms');
  console.log(`[perf] ${prof.name} median ${metrics.join(' ')} js=${med('jsCount')} files/${(med('jsBytes') / 1024).toFixed(1)}KB api=${med('apiCount')}`);
  for (const [key, limit] of Object.entries(prof.budget)) {
    if (med(key) > limit) failures.push(`${prof.name} ${key} ${med(key)}ms > budget ${limit}ms`);
  }
}

async function main() {
  const count = sampleCount();
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ missing: run npm run build first');
  const failures = [];
  await withVerification((browser, sandbox) => withServer(sandbox, 'node-portable', async target => {
    for (const prof of PROFILES) await measureProfile(browser, prof, target, count, failures);
  }));
  if (failures.length) throw new Error('PERF BUDGET FAILED:\n  ' + failures.join('\n  '));
  console.log('ALL PERF BUDGETS PASSED');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
