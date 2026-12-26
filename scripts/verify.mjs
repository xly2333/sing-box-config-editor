import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { runCoreSuite } from './verify-core.mjs';
import { runNodeSuite } from './verify-node.mjs';
import { runExternalSuite, runConversionSamples } from './verify-sub.mjs';

const ROOT = process.cwd();
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function testFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...testFiles(full));
    else if (entry.name.endsWith('.test.mjs')) found.push(full);
  }
  return found;
}

async function runFormalSuites() {
  const roots = ['server/test', 'src/core/__tests__', 'src/adapters/__tests__', 'src/hooks/__tests__', 'src/components/__tests__'];
  const files = roots.flatMap(root => {
    const found = testFiles(path.join(ROOT, root));
    if (!found.length) throw new Error('Missing formal suites in ' + root);
    return found;
  }).sort();
  files.push(path.join(ROOT, 'scripts/verify-editor.mjs'));
  const openssl = [process.env.OPENSSL_BIN, 'D:\\AI\\runtimes\\git\\usr\\bin\\openssl.exe', 'D:\\AI\\runtimes\\git\\ucrt64\\bin\\openssl.exe']
    .filter(Boolean).find(file => fs.existsSync(file));
  const env = { ...process.env };
  if (openssl) env.PATH = `${path.dirname(openssl)}${path.delimiter}${env.PATH || ''}`;
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise(resolve => {
    child.once('error', error => { stderr += String(error); resolve(1); });
    child.once('close', value => resolve(value ?? 1));
  });
  const count = key => Number(stdout.match(new RegExp('^# ' + key + ' (\\d+)$', 'm'))?.[1] ?? 0);
  const tests = count('tests');
  const passed = count('pass');
  if (code !== 0 || tests === 0 || passed !== tests) {
    const failures = stdout.split(/\r?\n/).filter(line => line.startsWith('not ok '));
    throw new Error(`Formal suites failed (${passed}/${tests}, exit ${code})\n${failures.join('\n') || stderr.slice(-500)}`);
  }
  console.log(`[7] Formal server/core/adapters/hooks/components + editor: PASS (${passed}/${tests}, ${files.length} files)`);
}

try {
  const mod = await runCoreSuite();
  runConversionSamples(mod);
  await runNodeSuite('v' + packageJson.version);
  await runExternalSuite(mod);
  await runFormalSuites();
  console.log(`\nv${packageJson.version} required verifications passed (optional results above)`);
} catch (error) {
  console.error(`\nVERIFY FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
