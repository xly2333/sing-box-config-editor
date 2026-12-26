import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mock } from 'node:test';

// Bundle the same TS entry points the browser imports, without writing JS to the worktree.
const files = [
  'adapters/bridge', 'adapters/ksuBridge', 'adapters/ksuBox4', 'adapters/ksuShell',
  'adapters/httpBridge', 'adapters/offlineBridge', 'core/workspaceLoader',
  'core/subConvert', 'hooks/useConfigHistory', 'core/jsonc'
];
const { outputFiles } = await build({
  stdin: {
    contents: files.map(file => `export * from './src/${file}'`).join(';\n') +
      ";\nexport { exportNodeToShareUri as legacyExport } from './src/core/nodeOps'",
    resolveDir: process.cwd(), loader: 'ts'
  },
  external: ['react', 'jsonc-parser'], platform: 'node', format: 'cjs', bundle: true, write: false
});
const load = createRequire(import.meta.url);
export function fixture(react) {
  const mod = {};
  const resolve = name => name === 'react' && react ? react : load(name);
  new Function('module', 'require', outputFiles[0].text)(mod, resolve);
  return mod.exports;
}

export function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

export function kernel(t, execute = () => []) {
  const calls = [];
  replaceGlobal(t, 'window', { ksu: { exec(cmd, _opts, callback) {
    calls.push(cmd);
    const [code = 0, stdout = '', stderr = ''] = execute(cmd) || [];
    window[callback](code, stdout, stderr);
  } } });
  const b = new (fixture().KsuBridge)();
  b.writeAbsFileAtomic = mock.fn(async () => {});
  return { b, calls, writes: () => b.writeAbsFileAtomic.mock.callCount() };
}
