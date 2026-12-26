import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const theme = css('styles.css');
const ui = css('styles-ui.css');
const all = theme + ui + css('styles-widgets.css');

function tokens(selector) {
  const body = theme.split(selector + ' {')[1]?.split('}')[0];
  assert.ok(body, 'Missing ' + selector);
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}

function rgb(value, bg) {
  if (/^#[\da-f]{6}$/i.test(value)) return value.slice(1).match(/../g).map(x => parseInt(x, 16));
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
  assert.ok(m && bg, 'Unknown color or missing backing surface ' + value);
  return bg.map((v, i) => Number(m[i + 1]) * Number(m[4]) + v * (1 - Number(m[4])));
}

// WCAG 2.1, sRGB. Alpha is applied to the surface before linearization.
function luminance(rgb) {
  const [r, g, b] = rgb.map(x => x / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((u, v) => u - v);
  return (y + 0.05) / (x + 0.05);
}

for (const mode of ['dark', 'light']) {
  for (const accent of ['default', 'blue', 'sage', 'amber']) {
    test(mode + ' ' + accent + ' contrast', t => {
      const selector = mode === 'light' ? ":root[data-theme='light']" : ':root';
      const suffix = "[data-accent='" + accent + "']";
      const palette = { ...tokens(':root'), ...tokens(selector),
        ...(accent === 'default' ? {} : tokens(selector + suffix)) };
      const color = key => rgb(palette[key]);
      const values = {};
      function check(fg, bg, layer) {
        const surface = layer ? rgb(palette[layer], color(bg)) : color(bg);
        values[[fg, bg, layer].filter(Boolean).join('/')] = ratio(fg === 'white' ? [255, 255, 255] : color(fg), surface);
      }
      for (const fill of ['primary', 'primary-hover']) check('on-primary', fill);
      for (const fill of ['rose-solid', 'rose-solid-hover']) check('white', fill);
      for (const surface of ['bg', 'bg-modal', 'bg-card', 'bg-card-hover', 'bg-input', 'bg-elev', 'surface']) {
        for (const fg of ['text', 'text-muted', 'primary-fg', 'emerald', 'amber', 'info', 'rose', 'purple']) check(fg, surface);
        check('text-muted', surface, 'hover');
        check('text-muted', surface, 'purple-bg');
        check('text', surface, 'primary-bg');
        check('primary-fg', surface, 'primary-bg');
        for (const fg of ['emerald', 'amber', 'info', 'rose', 'purple']) check(fg, surface, fg + '-bg');
      }
      check('text-code', 'bg-code');
      check('text-muted', 'bg-code');
      check('text-muted', 'bg-gutter');
      check('diff-num-fg', 'bg-gutter');
      check('diff-num-fg', 'bg-code');
      for (const op of ['add', 'del']) {
        check('diff-num-fg', 'bg-code', 'diff-' + op + '-bg');
        check('diff-' + op + '-fg', 'bg-code', 'diff-' + op + '-bg');
      }
      const low = Object.entries(values).filter(([, v]) => v < 4.5);
      t.diagnostic('button ' + values['on-primary/primary'].toFixed(2) +
        ' gutter ' + values['diff-num-fg/bg-gutter'].toFixed(2) +
        ' min ' + Math.min(...Object.values(values)).toFixed(2) + ' (' + Object.keys(values).length + ' pairs)');
      assert.deepEqual(low, []);
    });
  }
}

test('readable text and focus styles use the measured tokens', () => {
  const rule = selector => ui.split(selector + ' {')[1]?.split('}')[0] || '';
  assert.match(rule('.code-gutter'), /color: var\(--diff-num-fg\)/);
  assert.match(rule('.code-gutter'), /background: var\(--bg-gutter\)/);
  assert.match(rule('.btn-primary'), /color: var\(--on-primary\)/);
  assert.match(rule('.btn-primary .muted'), /color: inherit/);
  assert.doesNotMatch(rule('.btn-primary .muted'), /opacity/);
  assert.match(rule('::placeholder'), /color: var\(--text-muted\)/);
  assert.match(rule('::placeholder'), /opacity: 1/);
  assert.match(theme, /:focus-visible\s*\{[^}]*outline: 2px solid var\(--primary-fg\)/);
  assert.doesNotMatch(all, /gradient\(|backdrop-filter\s*:/i);
});
