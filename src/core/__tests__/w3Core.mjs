import { build } from 'esbuild';

const modules = [
  'workspaceRead', 'workspaceLoader', 'jsonc', 'analyzer', 'dnsReferences', 'presetsModernize',
  'providerPaths', 'configOps', 'magicDns', 'adsLint', 'quickFixRunner', 'subClashXray', 'subShareUri'
];
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(), loader: 'ts',
    contents: modules.map(name => "export * from './src/core/" + name + "';").join('\n')
  },
  bundle: true, write: false, format: 'esm', platform: 'browser'
});
export const core = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text));
export const analyze = cfg => core.analyzeConfig(JSON.stringify(cfg));
