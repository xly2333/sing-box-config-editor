import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { measureDeslop, runDeslopSelfTest } from './verify-browser-deslop.mjs';

export const SAMPLE_CONFIG = `{
  "log": { "level": "error", "timestamp": true },
  "experimental": {
    "urltest_unified_delay": true, // 【1.15 新特性】统一测速延迟
    "cache_file": { "enabled": true, "path": "cache.db", "store_fakeip": true, "store_dns": true },
    "clash_api": { "default_mode": "Rule", "external_controller": "0.0.0.0:9090", "external_ui": "zashboard" }
  },
  "services": [{ "type": "api", "listen": "::", "listen_port": 9999, "dashboard": true }],
  "dns": {
    "strategy": "prefer_ipv4", // 【开启 IPv6】
    "servers": [
      { "type": "quic", "tag": "alidns-quic", "server": "223.5.5.5" },
      { "type": "https", "tag": "dnspub-doh", "server": "doh.pub" },
      { "type": "https", "tag": "cf-dot", "detour": "📦 sing-box", "server": "1.1.1.1" },
      { "type": "fakeip", "tag": "fakeip", "inet4_range": "198.18.0.0/15", "inet6_range": "fc00::/18" }
    ],
    "rules": [
      { "rule_set": ["geosite-category-ads-all"], "action": "reject" },
      { "rule_set": ["direct"], "server": "alidns-quic" }, // 【保留DNS内行注释】
      { "rule_set": "cn", "server": "dnspub-doh" },
      { "query_type": ["AAAA"], "action": "predefined", "rcode": "NOERROR" },
      { "server": "fakeip" }
    ],
    "final": "cf-dot",
    "optimistic": { "enabled": true, "timeout": "1h0m0s" }
  },
  "http_clients": [
    { "tag": "default", "version": 2, "detour": "direct" },
    { "tag": "proxy", "version": 2, "detour": "📦 sing-box" },
    { "tag": "provider-dl", "version": 2, "detour": "direct" }
  ],
  "inbounds": [
    {
      "type": "ebpf",
      "tag": "ebpf-in",
      "local": {
        "enabled": true,
        "bypass_exclude": ["100.64.0.0/10", "fd7a:115c:a1e0::/48"]
      }
    },
    {
      "type": "mixed",
      "tag": "mixed-in",
      "listen": "127.0.0.1",
      "listen_port": 7080
    }
  ],
  "outbounds": [
    { "type": "selector", "tag": "📦 sing-box", "outbounds": ["Global-Auto", "HongKong-Auto", "🇸🇬 新加坡内联 01"], "providers": ["R", "R2"] },
    { "type": "selector", "tag": "FINAL", "outbounds": ["📦 sing-box", "direct"] },
    { "type": "direct", "tag": "direct" },
    { "type": "urltest", "tag": "Global-Auto", "providers": ["R"], "interval": "10m", "tolerance": 50 },
    { "type": "urltest", "tag": "HongKong-Auto", "providers": ["R"], "include": "(?i)香港|HK|Hong Kong", "interval": "10m", "tolerance": 50 },
    { "type": "vless", "tag": "🇸🇬 新加坡内联 01", "server": "sg.example.com", "server_port": 443, "uuid": "11111111-1111-1111-1111-111111111111" },
    { "type": "hysteria2", "tag": "🇯🇵 日本内联 02", "server": "jp.example.com", "server_port": 8443, "password": "demo" }
  ],
  "providers": [
    { "type": "local", "tag": "R2", "path": "./source/R2.json" },
    { "type": "remote", "tag": "R", "url": "https://example.com/sub", "path": "./source/R.json", "http_client": "provider-dl" }
  ],
  "route": {
    "default_http_client": "default",
    "rules": [
      { "action": "sniff" }, // 【保留路由内行注释】
      { "ip_version": 6, "action": "reject" },
      { "rule_set": ["proxy", "gfw", "domain-ai"], "outbound": "📦 sing-box" },
      { "ip_cidr": ["198.18.0.0/15", "fc00::/18"], "outbound": "📦 sing-box" },
      { "rule_set": ["geosite-category-ads-all"], "action": "reject" },
      { "rule_set": ["direct"], "outbound": "direct" },
      { "rule_set": ["private", "cn", "cnip"], "outbound": "direct" },
      { "outbound": "📦 sing-box" }
    ],
    "rule_set": [
      { "type": "remote", "tag": ["private", "cn", "cnip"], "url": "https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@sing-box-ruleset/{tag}.srs", "http_client": "default" },
      { "type": "remote", "tag": "geosite-category-ads-all", "url": "https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ads-all.srs", "http_client": "default" },
      { "type": "remote", "tag": "gfw", "url": "https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@sing/geo/geosite/gfw.srs", "http_client": "default" },
      { "type": "remote", "tag": "domain-ai", "url": "https://gh-proxy.com/https://raw.githubusercontent.com/Yuu518/sing-box-rules/rule_set/rule_set_site/category-ai-!cn.srs", "http_client": "default" },
      { "type": "local", "tag": ["block", "direct", "proxy"], "format": "source", "path": "./source/{tag}.json" }
    ],
    "final": "FINAL",
    "find_process": false
  }
}
`;

export const SAMPLE_R = `# upload=1073741824; download=5368709120; total=107374182400; expire=1893456000;
{"outbounds":[{"type":"vless","tag":"🇭🇰 香港 HK 01","server":"hk.example.com","server_port":443},{"type":"anytls","tag":"🇯🇵 日本 JP 01","server":"jp.example.com","server_port":8443}]}
`;

export const SAMPLE_R2 = `{"outbounds":[{"type":"hysteria2","tag":"🇺🇸 美国 US 01","server":"us.example.com","server_port":443}]}
`;

export function createSandbox() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-e2e-work-'));
  const boxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbedit-e2e-box-'));
  fs.writeFileSync(path.join(workDir, 'config.json'), SAMPLE_CONFIG, 'utf8');
  fs.writeFileSync(path.join(workDir, 'config.alt.json'), SAMPLE_CONFIG.replace('"level": "error"', '"level": "info"'), 'utf8');
  fs.mkdirSync(path.join(workDir, 'source'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'source', 'direct.json'), JSON.stringify({ version: 2, rules: [{ domain_suffix: ['qq.com', 'weixin.qq.com.cn'] }] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'proxy.json'), JSON.stringify({ version: 2, rules: [{ domain_suffix: ['openai.com', 'claude.ai'] }] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'block.json'), JSON.stringify({ version: 2, rules: [{ domain_suffix: ['doubleclick.net'] }] }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'R.json'), SAMPLE_R, 'utf8');
  fs.writeFileSync(path.join(workDir, 'source', 'R2.json'), SAMPLE_R2, 'utf8');
  fs.mkdirSync(path.join(workDir, 'log'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'log', 'sing_e2e.log'), 'INFO[0000] sing-box started\nWARN[0001] sample log line for filter test\nERROR[0002] mock 429 rate-limit test\n', 'utf8');

  fs.mkdirSync(path.join(boxDir, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(boxDir, 'scripts', 'tproxy.conf'),
    'PROXY_MODE=0\nPROXY_IPV6=1\nBLOCK_QUIC=false\nPERFORMANCE_MODE=false\nAPP_PROXY_ENABLE=false\nAPP_PROXY_MODE="blacklist"\nBYPASS_IPv4_LIST="0.0.0.0/8 100.64.0.0/10"\n',
    'utf8'
  );
  return { workDir, boxDir };
}

export async function waitForServer(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

export async function measureVisibleLayout(page, label, extraSelectors = []) {
  const result = await page.evaluate((extras) => {
    const violations = [];
    let measuredCount = 0;

    // 1. Page horizontal overflow
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    if (docOverflow > 2) {
      violations.push({ kind: 'page-overflow', detail: `document.scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${window.innerWidth}` });
    }

    // 1b. De-slop style invariants (no backdrop-filter glassmorphism, no background gradients)
    const bodyBgImg = getComputedStyle(document.body).backgroundImage;
    if (bodyBgImg && bodyBgImg !== 'none') {
      violations.push({ kind: 'deslop-gradient', detail: `body backgroundImage=${bodyBgImg.slice(0, 60)}` });
    }
    for (const sel of ['.topbar', '.card', '.bottom-nav']) {
      const el = document.querySelector(sel);
      if (el) {
        const bf = getComputedStyle(el).backdropFilter;
        if (bf && bf !== 'none') {
          violations.push({ kind: 'deslop-glass', detail: `${sel} backdropFilter=${bf}` });
        }
      }
    }

    // 1c. De-slop: colour is reserved for the one primary action; tinted semantic action buttons must stay rare
    const tinted = [...document.querySelectorAll('.btn:not(.btn-primary):not(.btn-danger-solid)')].filter((b) => {
      if (!(b instanceof HTMLElement) || !b.offsetParent) return false;
      const m = getComputedStyle(b).backgroundColor.match(/[\d.]+/g);
      if (!m) return false;
      const [r, g, bl, a = 1] = m.map(Number);
      return a > 0.05 && Math.max(r, g, bl) - Math.min(r, g, bl) > 24;
    });
    if (tinted.length > 3) {
      violations.push({
        kind: 'deslop-tinted-buttons',
        detail: `${tinted.length} tinted action buttons (>3): ${tinted.slice(0, 4).map((b) => b.innerText.trim()).join(' / ')} -> use neutral .btn; colour only for .btn-primary / state`
      });
    }

    // 1d. Buttons that carry a text label must show it at every width (user cannot tell icons apart)
    for (const b of document.querySelectorAll('.btn, .nav-btn, .subnav-pill')) {
      if (!(b instanceof HTMLElement) || !b.offsetParent) continue;
      if ((b.textContent || '').trim() && !(b.innerText || '').trim()) {
        violations.push({ kind: 'button-label-hidden', detail: `label "${b.textContent.trim().slice(0, 20)}" hidden at ${window.innerWidth}px -> keep button text visible, do not collapse to icon-only` });
      }
    }

    // 1e. Issue rows: severity icon stays on the title's first line and the fix button stays beside the title
    for (const row of document.querySelectorAll('.issue-item > .row-between')) {
      if (!(row instanceof HTMLElement) || !row.offsetParent || !row.firstElementChild) continue;
      const head = row.firstElementChild;
      const top = head.getBoundingClientRect().top;
      const btn = row.querySelector(':scope > .btn');
      if (btn && btn.getBoundingClientRect().top > top + 6) {
        violations.push({ kind: 'issue-button-wrapped', detail: `fix button wrapped under "${head.textContent.trim().slice(0, 24)}" -> keep .issue-item row nowrap` });
      }
      const ico = head.querySelector('.issue-ico');
      const tn = [...head.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      if (ico && tn) {
        const range = document.createRange();
        range.selectNodeContents(tn);
        const firstLine = range.getClientRects()[0];
        if (firstLine && firstLine.top > ico.getBoundingClientRect().top + 6) {
          violations.push({ kind: 'issue-icon-orphan', detail: `severity icon alone on its own line before "${tn.textContent.trim().slice(0, 24)}"` });
        }
      }
    }

    const isVis = (el) => {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const getScrollContainer = (el) => {
      let cur = el.parentElement;
      while (cur && cur !== document.body) {
        const cs = getComputedStyle(cur);
        if (/(auto|scroll|clip|hidden)/.test(cs.overflowX) || /(auto|scroll|clip|hidden)/.test(cs.overflowY)) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    };

    // 2. Measure visible text-bearing UI elements for clipping, container escape, and font-size >= 12px
    const textEls = document.querySelectorAll([
      '.topbar-title', '.badge', '.btn', '.nav-btn', '.subnav-pill',
      '.card-title', '.stat-label', '.stat-value', '.chip',
      '.topology-stage', '.data-table th', '.data-table td',
      ...extras
    ].join(','));

    for (const el of textEls) {
      if (!isVis(el)) continue;
      measuredCount++;
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);

      const fsPx = parseFloat(cs.fontSize);
      if (Number.isFinite(fsPx) && fsPx < 11.9) {
        violations.push({
          kind: 'font-too-small',
          text: (el.innerText || '').trim().slice(0, 40),
          cls: el.className,
          detail: `fontSize=${fsPx}px (<12px)`
        });
      }

      const allowsScroll = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
      const isEllipsized = cs.textOverflow === 'ellipsis' && cs.overflowX === 'hidden';
      if (!allowsScroll && !isEllipsized && el.scrollWidth - el.clientWidth > 3) {
        violations.push({
          kind: 'text-overflow',
          text: (el.innerText || '').trim().slice(0, 60),
          cls: el.className,
          detail: `scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`
        });
      }

      const parentBox = el.closest('.card, .stat-box, .sub-card, .modal-box, .topbar, .bottom-nav, [data-measure-box]');
      if (parentBox && parentBox !== el && isVis(parentBox)) {
        const scroller = getScrollContainer(el);
        const insideHorizontalScroll = scroller && scroller !== parentBox && (getComputedStyle(scroller).overflowX === 'auto' || getComputedStyle(scroller).overflowX === 'scroll');
        if (!insideHorizontalScroll) {
          const pRect = parentBox.getBoundingClientRect();
          if (rect.right > pRect.right + 3 || rect.left < pRect.left - 3) {
            violations.push({
              kind: 'container-escape',
              text: (el.innerText || '').trim().slice(0, 60),
              cls: el.className,
              detail: `el[${Math.round(rect.left)}..${Math.round(rect.right)}] outside box[${Math.round(pRect.left)}..${Math.round(pRect.right)}]`
            });
          }
        }
      }
    }

    // 3. Measure overlap between adjacent visible siblings inside key groups
    const groupSelectors = [
      '.topbar-actions', '.bottom-nav', '.subnav-bar', '.topology-grid',
      '.chip-list', '.segmented', '.card-header > .row', '[data-measure-group]'
    ];
    for (const gSel of groupSelectors) {
      for (const grp of document.querySelectorAll(gSel)) {
        if (!isVis(grp)) continue;
        const kids = Array.from(grp.children).filter(isVis);
        for (let i = 0; i < kids.length; i++) {
          const a = kids[i].getBoundingClientRect();
          for (let j = i + 1; j < kids.length; j++) {
            const b = kids[j].getBoundingClientRect();
            const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ox > 2 && oy > 2) {
              violations.push({
                kind: 'sibling-overlap',
                group: gSel,
                a: (kids[i].innerText || '').trim().slice(0, 40),
                b: (kids[j].innerText || '').trim().slice(0, 40),
                detail: `overlap ${Math.round(ox)}x${Math.round(oy)}px`
              });
            }
          }
        }
      }
    }

    return { measuredCount, violations };
  }, extraSelectors);

  if (result.measuredCount < 10) {
    throw new Error(`[${label}] Layout check measured too few elements (${result.measuredCount})`);
  }
  return result;
}

export async function runMeasurementSelfTest(page) {
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = '__measure_self_test__';
    host.style.cssText = 'position:fixed;left:20px;top:80px;z-index:9999;display:flex;gap:12px;background:#111;padding:12px;';

    const box1 = document.createElement('div');
    box1.setAttribute('data-measure-box', '1');
    box1.style.cssText = 'width:70px;height:24px;overflow:hidden;';
    const ov = document.createElement('span');
    ov.className = 'badge';
    ov.style.cssText = 'display:block;width:60px;overflow:hidden;white-space:nowrap;';
    ov.textContent = 'SUPER_LONG_OVERFLOWING_TEXT_1234567890';
    box1.appendChild(ov);

    const grp = document.createElement('div');
    grp.setAttribute('data-measure-group', '1');
    grp.style.cssText = 'position:relative;width:160px;height:30px;';
    const l1 = document.createElement('span');
    l1.className = 'badge';
    l1.style.cssText = 'position:absolute;left:0;top:0;width:90px;';
    l1.textContent = 'Label-A';
    const l2 = document.createElement('span');
    l2.className = 'badge';
    l2.style.cssText = 'position:absolute;left:20px;top:0;width:90px;';
    l2.textContent = 'Label-B';
    grp.append(l1, l2);

    const box3 = document.createElement('div');
    box3.setAttribute('data-measure-box', '1');
    box3.style.cssText = 'position:relative;width:80px;height:30px;';
    const esc = document.createElement('span');
    esc.className = 'badge';
    esc.style.cssText = 'position:absolute;left:70px;top:0;white-space:nowrap;';
    esc.textContent = 'ESCAPED_OUTSIDE_BOX';
    box3.appendChild(esc);

    host.append(box1, grp, box3);
    document.body.appendChild(host);
  });

  const faulted = await measureVisibleLayout(page, 'self-test-injected');
  const kinds = new Set(faulted.violations.map((v) => v.kind));
  const okAll3 = kinds.has('text-overflow') && kinds.has('sibling-overlap') && kinds.has('container-escape');

  await page.evaluate(() => {
    document.getElementById('__measure_self_test__')?.remove();
  });

  if (!okAll3) {
    throw new Error(`Layout measurement self-test FAILED to detect all 3 faults! Detected: ${Array.from(kinds).join(', ')}`);
  }
  console.log(`[self-test] Layout measurement detected all 3 injected faults (${Array.from(kinds).join(', ')}) over ${faulted.measuredCount} elements: PASS`);
  await runDeslopSelfTest(page);
}

export function attachPageMonitors(page, state) {
  page.on('console', (msg) => { if (msg.type() === 'error') state.consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => state.pageErrors.push(String(err)));
  page.on('dialog', async (dlg) => {
    state.nativeDialogs.push(`${dlg.type()}: ${dlg.message()}`);
    await dlg.dismiss();
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('favicon.ico')) {
      state.badResponses.push(`${res.status()} ${res.url()}`);
    }
  });
}

export async function snapAndMeasure(page, shotDir, filename, label, state) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(240);
  await page.screenshot({ path: path.join(shotDir, filename), fullPage: true });
  state.shots.push(filename);
  const m = await measureVisibleLayout(page, label);
  m.violations.push(...(await measureDeslop(page)));
  if (m.violations.length > 0) {
    state.addFinding(`[LAYOUT:${label}] ${m.violations.length} violation(s): ${JSON.stringify(m.violations.slice(0, 4))}`);
  }
  console.log(`[shot] ${filename} | measured=${m.measuredCount} | layout_violations=${m.violations.length}`);
}
