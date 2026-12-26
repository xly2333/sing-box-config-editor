import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { before, after } from 'node:test';

// Exercise real React scheduling, native focus and textarea selection, with
// deterministic barriers instead of sleeps or a production backend.
let browser, script;
before(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: String.raw`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { DialogProvider, useDialog } from './src/components/DialogProvider';
      import { ProfilesCard } from './src/components/ProfilesCard';
      import { CodeTab } from './src/components/CodeTab';
      import { useWorkspaceController } from './src/hooks/useWorkspaceController';
      import { OfflineBridge } from './src/adapters/offlineBridge';
      import { workspaceBridge } from './src/hooks/useWorkspaceBridge';
      import { HttpBridge } from './src/adapters/httpBridge';
      const b = window.b = new OfflineBridge();
      window.http = dir => workspaceBridge(new HttpBridge(), dir, 'A.json', () => true);
      window.files = { 'config.json': '{"log":{"level":"info"}}', 'B.json': '{"route":{}}' };
      window.dir = 'D1';
      window.writes = [];
      window.calls = [];
      window.barrier = () => {
        let release;
        const wait = new Promise(r => { release = r; });
        window.release = release;
        return wait;
      };
      b.getEnv = async () => ({ workDir: dir, adapter: 'offline', configFiles: ['config.json','B.json'] });
      b.setWorkDir = async d => { window.dir = d; return { ok: true, workDir: d }; };
      b.readFile = async f => {
        if (!(f in files)) throw new Error('access denied');
        return { content: files[f] };
      };
      b.writeFile = async (name, content, opts) => {
        writes.push({ name, content, opts });
        files[name] = content;
        return { ok: true, rel: name };
      };
      b.fetchSubscription = async opts => ({ ok: true, content: '{}' });
      b.listProfiles = async () => [{ name: 'daily.json', bytes: 4 }];
      b.activateProfile = async (name, target, opts) => {
        calls.push({ name, target, opts });
        return opts.forceSkipCheck
          ? { ok: true, content: '{"dns":{}}', skipped: true }
          : { ok: false, needsConfirm: true, skipped: true };
      };
      // W1 readers may be bound once on mount. Keep delay injection behind
      // those bindings so each test controls the real in-flight operation.
      const source = Object.create(b);
      for (const method of ['readFile', 'readBackup', 'listBackups']) {
        source[method] = (...args) => b[method](...args);
      }
      const backend = window.backend = window.mode === 'offline' ? new OfflineBridge()
        : window.mode === 'http' ? new HttpBridge() : source;
      const createBridge = async () => backend;
      function Probe() {
        const w = window.w = useWorkspaceController(() => {}, createBridge);
        window.dialog = useDialog();
        if (w.loading || !w.bridge) return null;
        return <ProfilesCard bridge={w.bridge} workDir={w.expectedWorkDir} activeConfigFile={w.activeConfigFile}
          rawConfig={w.rawConfig} isDirty={w.isDirty} saving={w.saving}
          onActivateProfile={w.handleActivateProfile} onNotify={w.notify} />;
      }
      function Editor() {
        const [text, set] = React.useState('a\r\n  one\r\n  one\r\nlast');
        return <CodeTab activeConfigFile="config.json" savedConfig="" rawConfig={text}
          analysis={{ syntaxErrors: [], parsed: {} }} backups={[]} onUpdateConfig={set}
          checkResult={{ok:false, skipped:true, output:'skipped'}} />;
      }
      const root = createRoot(document.getElementById('root'));
      window.unmount = () => root.unmount();
      root.render(<React.StrictMode><DialogProvider><button id="before">before</button>
        {window.editor ? <Editor /> : <Probe />}</DialogProvider></React.StrictMode>);
    ` },
    bundle: true, write: false, define: { 'process.env.NODE_ENV': '"development"' }
  });
  script = bundle.outputFiles[0].text;
});
after(async () => { await browser?.close(); });

export async function mount(t, editor = false, mode = '', setup) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', async d => { errors.push('native dialog'); await d.dismiss(); });
  page.setDefaultTimeout(4000);
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.setContent('<div id="root"></div>');
  await page.evaluate(([editor, mode]) => { Object.assign(window, { editor, mode }); }, [editor, mode]);
  if (setup) await page.evaluate(setup);
  await page.addScriptTag({ content: script });
  if (!editor) await page.waitForFunction(() => window.w && !w.loading && ((mode === 'http' && w.failure) || (w.rawConfig && !w.companionsLoading)));
  else await page.waitForSelector('textarea');
  return page;
}

export async function edit(page, text) {
  await page.evaluate(text => w.updateConfig(text), text);
  await page.waitForFunction(text => w.rawConfig === text, text);
}

export async function accept(page) {
  await page.locator('[role=dialog] .btn-danger-solid').click();
}
