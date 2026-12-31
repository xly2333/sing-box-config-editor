import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { before, after } from 'node:test';
import assert from 'node:assert/strict';

// Optional red run in the original repository: set W2A_BASELINE=a7d7cd7.
// The normal green run needs no Git history. Both use the same browser and
// bridge. Observe props at RulesTab, ProvidersTab, and FeaturesTab boundaries without invoking their UI.
const base = process.env.W2A_BASELINE;
function read(file) {
  const rel = path.relative(process.cwd(), file).replaceAll('\\', '/');
  return base ? execFileSync('git', ['show', base + ':' + rel], { encoding: 'utf8' })
    : readFileSync(file, 'utf8');
}
let browser, script;
before(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const { outputFiles } = await build({
    bundle: true, write: false, define: { __APP_VERSION__: '"test"', 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'observe-shell',
      setup(build) {
        build.onLoad({ filter: /[\\/]adapters[\\/]bridge\.ts$/ }, () => ({
          contents: 'export const createPlatformBridge = async () => window.backend'
        }));
        build.onLoad({ filter: /[\\/](RulesTab|ProvidersTab|FeaturesTab)\.tsx$/ }, ({ path: file }) => {
          const id = path.basename(file, '.tsx');
          return { contents: 'export function ' + id + '(props){ window.' + id + '=props; return null }' };
        });
        build.onLoad({ filter: /[\\/](App|AppHeader|OverviewTab|ProfilesCard|DialogProvider|TopologyCard|CodeTab)\.tsx$/ }, ({ path: file }) => {
          const id = path.basename(file, '.tsx');
          let contents = read(file);
          if (id === 'App') contents = contents.replace("import('./components/CodeTab')",
            "(window.rejectCode ? Promise.reject(new Error('chunk unavailable')) : import('./components/CodeTab'))");
          if (['AppHeader', 'OverviewTab', 'CodeTab'].includes(id)) {
            contents = contents.replace('export const ' + id + ':', 'const Original:') +
              '\nexport function ' + id + '(props){ window.' + id + '=props; return <Original {...props}/> }';
          }
          return { contents, loader: 'tsx' };
        });
      }
    }],
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: String.raw`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { App } from './src/App';
      import { DialogProvider, useDialog } from './src/components/DialogProvider';
      import { OfflineBridge } from './src/adapters/offlineBridge';
      function Observe() { window.dialog = useDialog(); return null; }
      const b = window.backend = new OfflineBridge();
      window.writes = [];
      window.calls = [];
      window.dir = 'D1';
      window.waits = {};
      window.gate = name => {
        const gate = {};
        gate.wait = new Promise(resolve => { gate.release = resolve; });
        waits[name] = gate;
      };
      window.pause = async name => {
        const g = waits[name];
        if (!g) return;
        g.entered = true;
        await g.wait;
      };
      window.documents = {
        'config.json': initial,
        'B.json': '{"route":{}}',
        'C.json': '{"dns":{}}',
        'custom/a.json': '{"rules":[{"port":1}]}',
        'custom/b.json': '{"rules":[{"port":2}]}',
        'custom/p.json': '# upload=7\n{"extra":12,"outbounds":[]}'
      };
      b.getEnv = async () => {
        const workDir = dir;
        await pause('env');
        return { adapter: 'http', platform: 'windows', workDir, configFiles: ['config.json','B.json','C.json'] };
      };
      b.setWorkDir = async workDir => { window.dir = workDir; return {ok:true, workDir}; };
      b.readFile = async f => {
        const content = documents[f];
        await pause(f);
        if (typeof content !== 'string') throw new Error('unreadable');
        return { content };
      };
      b.writeFile = async (rel, text, opts) => {
        writes.push({ rel, text, opts, dir });
        await pause('write');
        return { ok: true, rel };
      };
      b.listBackups = async () => { await pause('backups'); return []; };
      b.readBackup = async () => { await pause('restore'); return window.backupText ?? '{"dns":{}}'; };
      b.saveProfile = async name => { calls.push(name); return {ok:true, name}; };
      b.listProfiles = async () => [{name:'daily.json',bytes:12}];
      b.activateProfile = async (name, target, opts) => {
        calls.push({name, target, opts});
        await pause('activate');
        return opts?.forceSkipCheck ? { ok:true, content:'{"log":{}}', skipped:true }
          : { ok:false, skipped:true, needsConfirm:true, error:'no core' };
      };
      b.checkConfig = async () => ({ ok:false, skipped:true, output:'no core' });
      const root = createRoot(document.getElementById('root'));
      window.dispose = () => root.unmount();
      window.frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      root.render(<DialogProvider><Observe/><App/></DialogProvider>);
    ` }
  });
  script = outputFiles[0].text;
});
after(async () => { await browser?.close(); });

export async function screen(t, initial = '{"log":{}}') {
  const p = await browser.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.setDefaultTimeout(2500);
  t.after(async () => { await p.close(); assert.deepEqual(errors, []); });
  await p.setContent('<div id="root"></div>');
  await p.evaluate(s => { window.initial = s; }, initial);
  await p.addScriptTag({ content: script });
  await p.waitForFunction(() => window.AppHeader && !AppHeader.loading && window.OverviewTab);
  await p.evaluate(() => { window.navigate = OverviewTab.onNavigateTab; return frames(); });
  return p;
}

export async function view(p, tab) {
  await p.evaluate(tab => { window[tab + 'Tab'] = null; navigate(tab.toLowerCase()); }, tab);
  await p.waitForFunction(tab => !!window[tab + 'Tab'], tab);
  await p.evaluate(() => frames());
}

export async function dirty(p, text = '{"log":{"level":"error"}}') {
  await view(p, 'Code');
  await p.evaluate(text => CodeTab.onUpdateConfig(text), text);
  await p.waitForFunction(() => AppHeader.isDirty);
}

export async function switchFile(p, file) {
  await p.evaluate(file => AppHeader.onSwitchConfigFile(file), file);
  await p.waitForFunction(file => !AppHeader.loading && AppHeader.activeConfigFile === file, file);
  await p.evaluate(() => frames());
}
