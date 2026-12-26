import { before, after } from 'node:test';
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
      import { DnsServersCard } from './src/components/DnsServersCard';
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
      const views = { DnsServersCard, RulesTab, ProvidersTab, EditNodeModal };
      const calls = { saves: [], updates: [], notices: [], fetches: [], received: [] };
      let view, props;
      const render = () => {
        const Tag = views[view];
        flushSync(() => root.render(<DialogProvider><Tag {...props}/></DialogProvider>));
      };
      function mount(name, config = {}, options = {}) {
        view = name;
        const rawConfig = options.rawConfig ?? JSON.stringify(config);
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

export async function pageFor(t) {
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
