import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { APP_VERSION, PROJECT_ROOT } from '../fs-utils.mjs';
import { editor, listen, workspace } from './fixtures.mjs';

test('P2 proxy_mode takes precedence for both APIs and writes go to its original file', async t => {
  const { api, put, read } = await editor(t);
  const first = 'APP_PROXY_MODE="blacklist"\n';
  put('scripts/tproxy.conf', first);
  put('settings.ini', 'proxy_mode="whitelist"\n');
  const check = async mode => {
    assert.equal((await api('env')).box4.proxyMode, mode);
    assert.equal((await api('box4/extra')).appProxyMode, mode);
  };
  await check('whitelist');
  for (const mode of ['blacklist', 'whitelist']) {
    assert.equal((await api('box4/update', { APP_PROXY_MODE: mode })).ok, true);
    assert.equal(read('scripts/tproxy.conf'), first);
    assert.equal(read('settings.ini'), 'proxy_mode="' + mode + '"\n');
    await check(mode);
  }
});

test('P2 VBS probe uses identity and rejects each incorrect field without launching a browser', async t => {
  const { dir, root } = workspace(t);
  const script = fs.readFileSync(new URL('../../scripts/start-windows.vbs', import.meta.url), 'utf8');
  const lines = script.slice(script.indexOf('Probe = '), script.indexOf('Function RunHidden')).trim().split(/\r?\n/);
  const command = lines.map(line => line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')).replaceAll('""', '"')).join('');
  const source = command.match(/^node\.exe -e "(.+)"$/)[1];
  const identity = { adapter: 'http', backend: 'node-portable', version: APP_VERSION, workDir: dir };
  let response, request;
  const base = await listen(t, http.createServer((req, res) => {
    request = req.url;
    res.end(JSON.stringify(response));
  }));
  const endpoint = 'http://127.0.0.1:9099/api/env?probe=identity';
  assert.ok(source.includes(endpoint));
  const code = source.replace('http://127.0.0.1:9099', base);
  for (const [patch, expected] of [[{}, 0], [{ adapter: 'other' }, 3], [{ backend: 'other' }, 3],
    [{ version: 'v0' }, 3], [{ workDir: root }, 2], [{ workDir: '.' }, 3]]) {
    request = '';
    response = { ...identity, ...patch };
    const child = spawn(process.execPath, ['-e', code], {
      stdio: 'ignore', windowsHide: true,
      env: { ...process.env, SBEDIT_PROJECT: PROJECT_ROOT, SBEDIT_EXPECTED: dir }
    });
    const [status] = await once(child, 'close');
    assert.equal(request, '/api/env?probe=identity');
    assert.equal(status, expected);
  }
});

test('AS7-05 AS11-P2 both README files reference five current packages and current install examples', () => {
  for (const name of ['README.md', 'README_EN.md']) {
    const doc = fs.readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
    for (const [pkg, ext, count] of [['sb-edit-android-arm64', 'zip', 2], ['sing-box-edit-windows-amd64', 'exe', 2],
      ['sing-box-edit-ksu', 'zip', 1], ['sing-box-edit-portable', 'zip', 1], ['sing-box-edit-web-static', 'zip', 1]]) {
      assert.ok(doc.split(pkg + '-' + APP_VERSION + '.' + ext).length > count, name + ' ' + pkg);
    }
    assert.doesNotMatch(doc, /-v1\.8\.0\.(?:zip|exe)/);
  }
});
