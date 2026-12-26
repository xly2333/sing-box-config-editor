// De-slop invariants measured in the real page (see DESIGN.md "颜色只给主操作和状态" / 图标).
// Called from snapAndMeasure for every screenshot; self-tested by injecting each fault.

// Preserve the original array return type for callers that only need violations.
export async function measureDeslop(page) {
  return (await inspectDeslop(page)).violations;
}

export async function inspectDeslop(page, selector = 'body') {
  return page.evaluate(selector => {
    const scope = document.querySelector(selector);
    const violations = [];
    const visible = el => el instanceof HTMLElement && el.getClientRects().length > 0 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });

    // 1. One page-level primary action per screen (topbar Save and dialogs excluded)
    const primaries = [...scope.querySelectorAll('.btn-primary')]
      .filter((b) => visible(b) && !b.closest('.topbar, .modal-box, .modal-mask, [role="dialog"]'));
    if (primaries.length > 1) {
      violations.push({
        kind: 'deslop-primary-crowd',
        detail: `${primaries.length} page-level .btn-primary: ${primaries.slice(0, 4).map((b) => b.innerText.trim()).join(' / ')} -> keep one; others use neutral .btn`
      });
    }

    // 2. No text glyphs standing in for icons ("+ 添加", "✓ 已装", "▸ 展开")
    for (const b of scope.querySelectorAll('.btn, .segmented button, .subnav-pill')) {
      if (!visible(b)) continue;
      const t = (b.innerText || '').trim();
      if (/^[+＋✓✔▸▾►▼]/.test(t)) {
        violations.push({ kind: 'deslop-glyph-icon', detail: `"${t.slice(0, 24)}" starts with a text glyph -> use lucide <Plus/> / <Check/> / <ChevronRight/>` });
      }
    }

    // 3. Health issues listed most severe first
    const rank = (el) => (el.classList.contains('issue-error') ? 0 : el.classList.contains('issue-warning') ? 1 : 2);
    const items = [...scope.querySelectorAll('.issue-item')].filter(visible);
    for (let i = 1; i < items.length; i++) {
      if (rank(items[i]) < rank(items[i - 1])) {
        violations.push({ kind: 'issue-order', detail: `issue #${i + 1} is more severe than #${i} -> sort error > warning > info` });
        break;
      }
    }

    // WCAG 2.1 1.4.3. Composite in sRGB before converting to linear luminance.
    function color(css) {
      const m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(css);
      if (!m) throw new Error('Unsupported computed color: ' + css);
      return [+m[1], +m[2], +m[3], Number(m[4] ?? 1)];
    }

    function over(front, back) {
      const a = front[3], b = back[3] * (1 - a);
      if (a + b === 0) return [0, 0, 0, 0];
      const rgb = [0, 1, 2].map(i => (front[i] * a + back[i] * b) / (a + b));
      return [...rgb, a + b];
    }

    function luminance(rgb) {
      const [r, g, b] = rgb.slice(0, 3).map(x => x / 255)
        .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    function ratio(el) {
      let ink = color(getComputedStyle(el).color);
      let paper = [0, 0, 0, 0];
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const bg = color(style.backgroundColor);
        ink = over(ink, bg);
        paper = over(paper, bg);
        // Inactive controls are exempt. Still test their actual color pair,
        // omitting only the deliberate dimming of the disabled control.
        if (!node.matches(':disabled')) {
          ink[3] *= Number(style.opacity);
          paper[3] *= Number(style.opacity);
        }
      }
      const canvas = [255, 255, 255, 1];
      const a = luminance(over(ink, canvas));
      const b = luminance(over(paper, canvas));
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }

    const counts = { primary: 0, gutter: 0, card: 0 };
    let minimum = Infinity;
    function check(el, group) {
      if (!visible(el)) return;
      counts[group]++;
      const value = ratio(el);
      minimum = Math.min(minimum, value);
      if (!(value >= 4.5)) {
        const { theme, accent } = document.documentElement.dataset;
        violations.push({
          kind: 'deslop-contrast',
          detail: [theme, accent || 'default', group, el.tagName, el.className, value.toFixed(3) + ':1 < 4.5:1'].join(' ')
        });
      }
    }
    for (const button of scope.querySelectorAll('.btn-primary')) check(button, 'primary');
    for (const el of scope.querySelectorAll('.code-gutter, .diff-num')) {
      if (el.textContent.trim()) check(el, 'gutter');
    }
    for (const el of scope.querySelectorAll('.card, .card *')) {
      if (el.closest('button, select, .btn, .code-gutter, .diff-num')) continue;
      if (el.matches('.card') || [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) check(el, 'card');
    }
    if (selector === 'body' && (!counts.primary || !counts.card ||
        (scope.querySelector('.code-editor-area') && !counts.gutter))) {
      throw new Error('Incomplete contrast coverage: ' + JSON.stringify(counts));
    }
    return { violations, counts, minimum };
  }, selector);
}

export async function settleColors(page) {
  await page.evaluate(() => Promise.allSettled(document.getAnimations()
    .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished)));
}

// Mirror the app's CSS theme attribute even when a modal blocks the theme switch.
// The interactive theme/accent flow separately exercises the app controls.
export async function measureBothThemes(page) {
  const root = page.locator('html');
  const original = await root.getAttribute('data-theme');
  if (!['dark', 'light'].includes(original)) throw new Error('Missing app theme');
  const change = async theme => {
    await root.evaluate((el, value) => { el.dataset.theme = value; }, theme);
    await settleColors(page);
  };
  const current = await inspectDeslop(page);
  try {
    await change(original === 'dark' ? 'light' : 'dark');
    const other = await inspectDeslop(page);
    return {
      counts: current.counts,
      violations: [...current.violations, ...other.violations.filter(v => v.kind === 'deslop-contrast')],
      minimum: Math.min(current.minimum, other.minimum)
    };
  } finally {
    await change(original);
  }
}

export async function runDeslopSelfTest(page) {
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = '__deslop_self_test__';
    host.style.cssText = 'position:fixed;left:20px;top:140px;z-index:9999;display:flex;flex-direction:column;gap:6px;background:#111;padding:8px;';
    host.innerHTML = '<button class="btn btn-primary" style="background:#000;color:#fff">A</button><button class="btn btn-primary" style="background:rgba(255,255,255,.02);color:#222">B</button>'
      + '<button class="btn">+ 添加</button>'
      + '<div class="issue-item issue-info">i</div><div class="issue-item issue-error">e</div>';
    document.body.appendChild(host);
  });
  try {
    const { violations } = await inspectDeslop(page, '#__deslop_self_test__');
    const kinds = new Set(violations.map(v => v.kind));
    const need = ['deslop-primary-crowd', 'deslop-glyph-icon', 'issue-order', 'deslop-contrast'];
    const missed = need.filter(k => !kinds.has(k));
    if (missed.length) throw new Error('De-slop self-test FAILED to detect: ' + missed.join(', '));
    console.log('[self-test] De-slop 4/4 PASS (' + need.join(', ') + ')');
  } finally {
    await page.evaluate(() => document.getElementById('__deslop_self_test__')?.remove());
  }
}
