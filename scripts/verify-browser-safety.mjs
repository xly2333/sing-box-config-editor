import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkIdentity } from './verify-browser-sandbox.mjs';

const btn = (root, name) => root.getByRole('button', { name, exact: true });
const editor = page => page.locator('.code-editor-area');
const save = page => page.locator('.topbar button.btn-primary');
const config = dir => fs.readFileSync(path.join(dir, 'config.json'));

export async function readDraft(page) {
  await page.locator('.sidebar .nav-btn', { hasText: '源码' }).click();
  return editor(page).inputValue();
}

export async function overview(page) {
  await page.locator('.sidebar .nav-btn', { hasText: '总览' }).click();
  await page.locator('.topology-grid').waitFor();
}

export async function dirty(page, expected = true) {
  await page.locator('.topbar .badge-amber', { hasText: '未保存' }).waitFor({ state: expected ? 'visible' : 'hidden' });
  assert.equal(await save(page).isEnabled(), expected, 'Save button state disagrees with draft');
}

export async function clickResponse(page, button, endpoint, method = 'POST') {
  const url = new URL(endpoint, page.url()).href;
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === url && r.request().method() === method),
    button.click()
  ]);
  return response;
}

async function danger(page, title, label) {
  const dialog = page.getByRole('dialog', { name: title });
  const confirm = btn(dialog, label);
  await confirm.waitFor();
  assert.ok(await confirm.evaluate(el => el.matches('.btn-danger-solid') && !el.disabled), title);
  assert.ok(await dialog.locator('.cancel:focus').count(), 'Danger dialog must focus Cancel');
  await page.keyboard.press('Enter');
  assert.ok(await dialog.isVisible(), title + ' closed on Enter');
  await confirm.focus();
  assert.ok(await confirm.evaluate(el => el === document.activeElement), 'Confirm did not receive focus');
  await page.keyboard.press('Enter');
  assert.ok(await dialog.isVisible(), title + ' accepted Enter on focused confirm');
  return { dialog, confirm };
}

function backupSet(dir) {
  return new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
}

async function saveAndCheckBackup(page, workDir) {
  const before = config(workDir);
  const backupDir = path.join(workDir, '.editor-backups');
  const previous = backupSet(backupDir);
  const text = await editor(page).inputValue();
  const draft = '// save-' + randomUUID() + '\n' + text;
  await editor(page).fill(draft);
  await dirty(page);
  assert.ok(await editor(page).inputValue() === draft, 'Unique edit did not reach the editor');
  assert.ok(config(workDir).equals(before), 'Disk changed before Save');
  const response = await clickResponse(page, save(page), '/api/fs/write');
  assert.equal(response.status(), 200);
  const result = await response.json();
  assert.ok(result?.ok === true && result.rel === 'config.json', 'Main save was not acknowledged');
  await dirty(page, false);
  checkSavedBytes(workDir, before, draft, previous, result.backupName);
  assert.ok(await editor(page).inputValue() === draft, 'Save changed the draft');
  console.log('[save] Changed config, exact draft and new original-byte backup PASS');
  return draft;
}

export function checkSavedBytes(workDir, before, draft, previous, backupName) {
  const backupDir = path.join(workDir, '.editor-backups');
  const saved = config(workDir);
  assert.ok(!saved.equals(before), 'Save did not change config.json');
  assert.ok(saved.equals(Buffer.from(draft)), 'Disk does not match submitted draft byte for byte');
  assert.ok(!draft.includes('\uFEFF') && !saved.includes(13), 'Expected LF without BOM');
  for (const comment of ['【保留DNS内行注释】', '【保留路由内行注释】']) assert.ok(draft.includes(comment), comment);
  const added = [...backupSet(backupDir)].filter(name => !previous.has(name) && /^config\.json\..+\.bak$/.test(name));
  assert.equal(added.length, 1, 'Expected one new config.json backup for this save');
  assert.equal(added[0], backupName);
  assert.ok(fs.readFileSync(path.join(backupDir, added[0])).equals(before), 'Wrong pre-save backup bytes');
}

export async function verifySave(page, target) {
  const { workDir } = target;
  const draft = await saveAndCheckBackup(page, workDir);
  const companion = page.locator('.stat-box', { hasText: /source_proxy\.json\..+\.bak/ }).first();
  await companion.waitFor();
  assert.match(await companion.innerText(), /伴生规则备份/);
  await btn(companion, '载入草稿').click();
  const { dialog } = await danger(page, '确认载入非主配置备份', '仍要载入草稿');
  await btn(dialog, '取消').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await editor(page).inputValue() === draft, 'Cancelled restore changed the editor');

  const writes = [];
  const observe = req => {
    if (req.method() === 'POST') writes.push(new URL(req.url()).pathname);
  };
  page.on('request', observe);
  try {
    for (const [invalid, reason] of [['{ "broken": ', /语法错误/], ['[{}]', /需要有效的 JSONC 对象/]]) {
      await page.locator('.toast-err').waitFor({ state: 'hidden' });
      await editor(page).fill(invalid);
      await page.locator('.badge-rose', { hasText: reason }).waitFor();
      await dirty(page);
      await save(page).click();
      await page.locator('.toast-err', { hasText: '顶层为对象' }).waitFor();
      await btn(page, '撤销未保存改动').click();
      await dirty(page, false);
      assert.ok(await editor(page).inputValue() === draft, 'Reset did not restore saved snapshot');
      assert.ok(config(workDir).equals(Buffer.from(draft)), 'Invalid draft modified disk');
      assert.deepEqual(writes, [], 'Invalid draft reached backend');
    }
  } finally {
    page.off('request', observe);
  }
  console.log('[safety] Companion cancel, syntax and invalid root blocked before POST PASS');
}

async function checkIssues(page, snap) {
  const items = page.locator('.issue-item:visible');
  const more = page.locator('.issue-more');
  const first = await items.allTextContents();
  assert.equal(first.length, 5, 'Issue preview must show five rows');
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  const remaining = Number((await more.innerText()).match(/显示其余 (\d+) 条/)?.[1]);
  assert.ok(remaining > 0);
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  assert.equal(await items.count(), 5 + remaining);
  const ranks = await items.evaluateAll(rows => rows.map(row =>
    ['error', 'warning', 'info'].findIndex(level => row.classList.contains('issue-' + level))));
  assert.deepEqual([...new Set(ranks)], [0, 1, 2], 'Fixture must exercise all severities');
  assert.deepEqual(ranks, [...ranks].sort(), 'Expanded issues out of order');
  await snap(page, '16-desktop-expanded-issues.png', 'expanded-issues');
  await btn(page, '收起').click();
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await items.allTextContents(), first, 'Collapsed preview changed');
}

async function checkSwitch(page, target, draft) {
  const { boxDir, workDir, baseUrl } = target;
  const alternate = path.join(boxDir, 'alternate');
  fs.mkdirSync(alternate);
  fs.writeFileSync(path.join(alternate, 'config.json'), '{}\n');
  const field = page.locator('.field', { hasText: '工作目录' }).locator('input');
  assert.equal(await field.inputValue(), workDir);
  await field.fill(alternate);
  await btn(page, '切换目录').click();
  const { dialog } = await danger(page, '放弃未保存草稿', '确认切换');
  assert.ok((await dialog.innerText()).includes(alternate));
  await btn(dialog, '取消').click();
  await dialog.waitFor({ state: 'hidden' });
  checkIdentity(await (await page.request.get(baseUrl + '/api/env')).json(), target);
  await dirty(page);
  assert.ok(await readDraft(page) === draft, 'Directory cancel lost draft');
  await overview(page);
  assert.equal(await field.inputValue(), workDir);
}

export function checkSkipped(status, body) {
  assert.equal(status, 409);
  assert.ok(body?.ok === false && body.skipped === true && body.needsConfirm === true &&
    body.check?.skipped === true && body.rel === 'config.json' &&
    typeof body.error === 'string' && body.error.trim(), 'Expected explicit skipped precheck');
}

export async function verifyProfiles(page, target, state, snap) {
  const { workDir } = target;
  const before = config(workDir);
  const profile = '// profile-' + randomUUID() + '\n' + before.toString();
  const draft = profile.replace('"final": "FINAL"', '"final": "E2E-MISSING"');
  assert.ok(profile !== draft, 'Missing dangling reference for severity test');
  await editor(page).fill(profile);
  await overview(page);
  const name = 'e2e-profile', renamed = name + '-renamed';
  const file = id => path.join(workDir, '.editor-profiles', id + '.json');
  const row = id => page.locator('.sub-card').filter({ has: page.getByText(id, { exact: true }) });
  await page.getByPlaceholder(/方案名/).fill(name);
  await btn(page, '另存当前为方案').click();
  await row(name).waitFor();
  assert.ok(fs.readFileSync(file(name)).equals(Buffer.from(profile)), 'Saved wrong profile');
  await btn(row(name), '重命名').click();
  await page.locator('.modal-box input').fill(renamed);
  await btn(page.getByRole('dialog'), '确定').click();
  await row(renamed).waitFor();
  assert.ok(!fs.existsSync(file(name)) && fs.existsSync(file(renamed)), 'Rename not persisted');
  await readDraft(page);
  await editor(page).fill(draft);
  await dirty(page);
  await overview(page);
  await checkIssues(page, snap);

  const posts = [];
  const observe = req => { if (req.method() === 'POST') posts.push(new URL(req.url()).pathname); };
  page.on('request', observe);
  try {
    await checkSwitch(page, target, draft);
    await btn(row(renamed), '切换生效').click();
    const first = await danger(page, '切换配置方案', '切换生效');
    assert.match(await first.dialog.innerText(), /当前未保存草稿将被丢弃/);
    assert.deepEqual(posts, [], 'Request before user confirmation');
    const endpoint = '/api/profiles/activate';
    const skipped = await clickResponse(page, first.confirm, endpoint);
    checkSkipped(skipped.status(), await skipped.json());
    const request = skipped.request().postDataJSON();
    assert.equal(request.name, renamed);
    assert.equal(request.targetConfig, 'config.json');
    assert.equal(request.expectedWorkDir, workDir);
    assert.ok(request.forceSkipCheck === undefined || request.forceSkipCheck === false);
    state.expectedSkip = skipped;
    const second = await danger(page, '无法执行内核预检', '跳过预检并激活');
    assert.deepEqual(posts, [endpoint], 'Forced activation before second confirmation');
    assert.ok(config(workDir).equals(before), 'Profile applied prematurely');
    const applied = await clickResponse(page, second.confirm, endpoint);
    assert.equal(applied.status(), 200);
    assert.deepEqual(applied.request().postDataJSON(), { ...request, forceSkipCheck: true });
    const result = await applied.json();
    assert.ok(result?.ok === true && result.name === renamed && result.content === profile &&
      result.check?.skipped === true, 'Activation response mismatch');
    await dirty(page, false);
    assert.ok(config(workDir).equals(Buffer.from(profile)), 'Activated wrong profile on disk');
    assert.ok(await readDraft(page) === profile, 'Activated wrong profile in editor');
    await overview(page);
    await btn(row(renamed), '删除').click();
    const remove = await danger(page, '删除配置方案', '确认删除');
    assert.ok(fs.existsSync(file(renamed)), 'Enter deleted profile');
    assert.deepEqual(posts, [endpoint, endpoint]);
    const deleted = await clickResponse(page, remove.confirm, '/api/profiles/delete');
    assert.equal(deleted.status(), 200);
    assert.equal((await deleted.json())?.ok, true);
    await row(renamed).waitFor({ state: 'detached' });
    assert.ok(!fs.existsSync(file(renamed)), 'Profile still exists after Delete');
    assert.deepEqual(posts, [endpoint, endpoint, '/api/profiles/delete']);
  } finally {
    page.off('request', observe);
  }
  console.log('[safety] Issues, directory cancel, focused Enter, profile 409 → force → delete PASS');
}
