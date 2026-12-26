import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './w2aBrowser.mjs';

test('replacement, same-batch unmount and later calls settle all dialog promises', async t => {
  const page = await mount(t);
  const results = await page.evaluate(async () => {
    const pending = [dialog.confirm('one'), dialog.prompt('two'), dialog.confirm('three')];
    unmount();
    return Promise.race([
      Promise.all([...pending, dialog.prompt('after')]),
      new Promise(resolve => setTimeout(() => resolve('timeout'), 500))
    ]);
  });
  assert.deepEqual(results, [false, null, false, null]);
});

test('mounted prompt resolves null on unmount', async t => {
  const page = await mount(t);
  await page.evaluate(() => { window.answer = dialog.prompt('name'); });
  await page.waitForSelector('[role=dialog] input');
  assert.equal(await page.evaluate(() => {
    unmount();
    return Promise.race([answer, new Promise(resolve => setTimeout(() => resolve('timeout'), 500))]);
  }), null);
});

test('danger button intercepts focused Enter, traps Tab, restores focus and accepts Space', async t => {
  const p = await mount(t);
  const open = () => p.evaluate(() => {
    document.querySelector('#before').focus();
    window.answer = dialog.confirm({ message: 'delete', danger: true });
  });
  await open();
  const button = p.locator('[role=dialog][aria-modal=true] .btn-danger-solid');
  await button.focus();
  await p.keyboard.press('Enter');
  assert.equal(await button.isVisible(), true);
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.ariaLabel), '关闭');
  await p.keyboard.press('Shift+Tab');
  assert.equal(await button.evaluate(el => document.activeElement === el), true);
  await p.keyboard.press('Escape');
  assert.equal(await p.evaluate(() => answer), false);
  await p.waitForSelector('#before:focus');
  await open();
  await button.focus();
  await p.keyboard.press('Space');
  assert.equal(await p.evaluate(() => answer), true);
});

test('CRLF offsets, first search hit and immediate valid jump after invalid lines', async t => {
  const p = await mount(t, true);
  const area = p.locator('textarea');
  const range = () => area.evaluate(el => [el.selectionStart, el.selectionEnd]);
  assert.match(await p.locator('.issue-info').innerText(), /已跳过/);
  await p.getByPlaceholder('搜索源码关键词…').fill('one');
  await p.getByRole('button', { name: '↓' }).click();
  assert.deepEqual(await range(), [4, 7]);
  const input = p.getByPlaceholder('行号');
  const jump = p.getByRole('button', { name: '跳行' });
  for (const invalid of ['1.5', '-1', '0', '1e2', 'x']) {
    await input.fill(invalid);
    await input.press('Enter');
    assert.ok(await jump.isDisabled());
  }
  await input.fill('3');
  assert.ok(await jump.isEnabled());
  await jump.click();
  assert.deepEqual(await range(), [8, 13]);
});

test('multi-line Tab and Shift+Tab keep selection and exclude trailing column zero', async t => {
  const p = await mount(t, true);
  const area = p.locator('textarea');
  const before = await area.inputValue();
  await area.focus();
  await area.evaluate(el => el.setSelectionRange(2, 14, 'backward'));
  await p.keyboard.press('Tab');
  assert.equal(await area.inputValue(), 'a\n    one\n    one\nlast');
  await p.keyboard.press('Shift+Tab');
  assert.equal(await area.inputValue(), before);
  assert.deepEqual(await area.evaluate(el => [el.selectionStart, el.selectionEnd]), [2, 14]);
  await area.evaluate(el => el.setSelectionRange(8, 8));
  await p.keyboard.press('Tab');
  assert.equal(await area.inputValue(), 'a\n  one\n    one\nlast');
})
