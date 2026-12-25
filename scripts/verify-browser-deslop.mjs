// De-slop invariants measured in the real page (see DESIGN.md "颜色只给主操作和状态" / 图标).
// Called from snapAndMeasure for every screenshot; self-tested by injecting each fault.

export async function measureDeslop(page) {
  return page.evaluate(() => {
    const violations = [];
    const visible = (el) => el instanceof HTMLElement && el.offsetParent !== null;

    // 1. One page-level primary action per screen (topbar Save and dialogs excluded)
    const primaries = [...document.querySelectorAll('.btn-primary')]
      .filter((b) => visible(b) && !b.closest('.topbar, .modal-box, .modal-mask, [role="dialog"]'));
    if (primaries.length > 1) {
      violations.push({
        kind: 'deslop-primary-crowd',
        detail: `${primaries.length} page-level .btn-primary: ${primaries.slice(0, 4).map((b) => b.innerText.trim()).join(' / ')} -> keep one; others use neutral .btn`
      });
    }

    // 2. No text glyphs standing in for icons ("+ 添加", "✓ 已装", "▸ 展开")
    for (const b of document.querySelectorAll('.btn, .segmented button, .subnav-pill')) {
      if (!visible(b)) continue;
      const t = (b.innerText || '').trim();
      if (/^[+＋✓✔▸▾►▼]/.test(t)) {
        violations.push({ kind: 'deslop-glyph-icon', detail: `"${t.slice(0, 24)}" starts with a text glyph -> use lucide <Plus/> / <Check/> / <ChevronRight/>` });
      }
    }

    // 3. Health issues listed most severe first
    const rank = (el) => (el.classList.contains('issue-error') ? 0 : el.classList.contains('issue-warning') ? 1 : 2);
    const items = [...document.querySelectorAll('.issue-item')].filter(visible);
    for (let i = 1; i < items.length; i++) {
      if (rank(items[i]) < rank(items[i - 1])) {
        violations.push({ kind: 'issue-order', detail: `issue #${i + 1} is more severe than #${i} -> sort error > warning > info` });
        break;
      }
    }
    return violations;
  });
}

export async function runDeslopSelfTest(page) {
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = '__deslop_self_test__';
    host.style.cssText = 'position:fixed;left:20px;top:140px;z-index:9999;display:flex;flex-direction:column;gap:6px;background:#111;padding:8px;';
    host.innerHTML = '<button class="btn btn-primary">A</button><button class="btn btn-primary">B</button>'
      + '<button class="btn">+ 添加</button>'
      + '<div class="issue-item issue-info">i</div><div class="issue-item issue-error">e</div>';
    document.body.appendChild(host);
  });
  const kinds = new Set((await measureDeslop(page)).map((v) => v.kind));
  await page.evaluate(() => document.getElementById('__deslop_self_test__')?.remove());
  const need = ['deslop-primary-crowd', 'deslop-glyph-icon', 'issue-order'];
  const missed = need.filter((k) => !kinds.has(k));
  if (missed.length) throw new Error(`De-slop self-test FAILED to detect: ${missed.join(', ')}`);
  console.log(`[self-test] De-slop checks detected all ${need.length} injected faults: PASS`);
}
