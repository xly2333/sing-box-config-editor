import {
  collectNestedRuleArray,
  isAdsRouteRule,
  isCnOrDirectRouteRule,
  isPublicListenAddr,
  isUnconditionalRule,
  toStringArray
} from './analyzerHelpers';
import type { Box4ConfigInfo, ConfigAnalysis, LintIssue } from './types';

export interface LintContext {
  cfg: Record<string, any>;
  box4?: Box4ConfigInfo | null;
  inbounds: any[];
  outbounds: any[];
  dnsServers: any[];
  dnsRules: any[];
  routeRules: any[];
  allDnsConds: any[];
  allRouteConds: any[];
  directTags: string[];
  ruleSetSet: Set<string>;
  hasLegacyDns: boolean;
  hasLegacyInboundSniff: boolean;
  clashCtrl: unknown;
}

export function runConfigLintRules(ctx: LintContext, issues: LintIssue[]): {
  ipv6Mode: ConfigAnalysis['ipv6Mode'];
  antiCheatSafe: boolean;
} {
  const {
    cfg, box4, inbounds, outbounds, dnsServers, dnsRules, routeRules,
    allDnsConds, allRouteConds, directTags, ruleSetSet,
    hasLegacyDns, hasLegacyInboundSniff, clashCtrl
  } = ctx;

  // 2. Shadowed / dead final checks
  if (cfg.route?.final && routeRules.length > 0) {
    const idx = routeRules.findIndex((r: any) => isUnconditionalRule(r) && typeof r.outbound === 'string');
    if (idx !== -1) {
      issues.push({
        id: 'shadow-route-final',
        severity: 'warning',
        category: 'shadow',
        title: `route.final ("${cfg.route.final}") 被第 ${idx + 1} 条无条件路由规则遮蔽`,
        detail: `第 ${idx + 1} 条规则 { "outbound": "${routeRules[idx].outbound}" } 会拦截所有剩余流量，导致切换 "${cfg.route.final}" 策略组不生效。`,
        fixable: 'remove-shadow-route'
      });
    }
  }

  if (cfg.dns?.final && dnsRules.length > 0) {
    const idx = dnsRules.findIndex((r: any) => isUnconditionalRule(r) && typeof r.server === 'string');
    if (idx !== -1) {
      issues.push({
        id: 'shadow-dns-final',
        severity: 'info',
        category: 'shadow',
        title: `dns.final ("${cfg.dns.final}") 被第 ${idx + 1} 条无条件规则 ("${dnsRules[idx].server}") 接管`,
        detail: '若这是刻意让剩余 A/AAAA 记录落入 FakeIP，属于正常设计，可忽略本提示。'
      });
    }
  }

  // 3. Routing & DNS Real-World Pitfalls
  const fakeIpPrefixes = ['198.18.', 'fc00:'];
  for (const s of dnsServers) {
    if (s?.type === 'fakeip') {
      if (typeof s.inet4_range === 'string') fakeIpPrefixes.push(s.inet4_range.split('/')[0].split('.').slice(0, 2).join('.') + '.');
      if (typeof s.inet6_range === 'string') fakeIpPrefixes.push(s.inet6_range.split('/')[0]);
    }
  }
  const fakeIpRuleIdx = routeRules.findIndex((r: any) => {
    const cidrs = toStringArray(r?.ip_cidr).map((c) => c.toLowerCase());
    return cidrs.some((c) => fakeIpPrefixes.some((p) => p && c.startsWith(p.toLowerCase()))) && typeof r?.outbound === 'string';
  });
  let lastCnRouteIdx = -1;
  routeRules.forEach((r: any, idx: number) => {
    if (isCnOrDirectRouteRule(r)) lastCnRouteIdx = idx;
  });
  if (fakeIpRuleIdx !== -1 && lastCnRouteIdx > fakeIpRuleIdx) {
    issues.push({
      id: 'fakeip-before-cn',
      severity: 'warning',
      category: 'routing',
      title: `FakeIP 路由规则 (#${fakeIpRuleIdx + 1}) 位于国内/直连规则 (#${lastCnRouteIdx + 1}) 之前`,
      detail: 'sniff 嗅探还原出国内域名后，目标 IP 仍为 198.18.x.x / fc00::，会提前命中 FakeIP 规则被强行送入代理；应移至 cn/direct 规则之后、ip_is_private 之前。',
      fixable: 'fix-fakeip-order'
    });
  }

  const isStandaloneDirectRule = (r: any) => {
    const rs = collectNestedRuleArray(r, 'rule_set');
    return rs.includes('direct') && !rs.some((x) => /^(cn|cnip|geosite-cn|geoip-cn)$/i.test(x));
  };
  const routeDirectSetIdx = routeRules.findIndex((r: any) => isStandaloneDirectRule(r));
  const dnsAdsIdx = dnsRules.findIndex((r: any) => collectNestedRuleArray(r, 'rule_set').some((x) => /ads|adblock|awavenue/i.test(x)));
  const dnsDirectSetIdx = dnsRules.findIndex((r: any) => isStandaloneDirectRule(r));
  const adsRejectIdx = routeRules.findIndex((r: any) => isAdsRouteRule(r));
  if (
    (adsRejectIdx !== -1 && routeDirectSetIdx !== -1 && adsRejectIdx < routeDirectSetIdx) ||
    (dnsAdsIdx !== -1 && dnsDirectSetIdx !== -1 && dnsAdsIdx < dnsDirectSetIdx)
  ) {
    const adsRule = adsRejectIdx !== -1 ? routeRules[adsRejectIdx] : dnsRules[dnsAdsIdx];
    const adsTagLabel = collectNestedRuleArray(adsRule, 'rule_set').find((x) => /ads|adblock|awavenue/i.test(x)) || 'ads';
    issues.push({
      id: 'ads-before-direct-whitelist',
      severity: 'warning',
      category: 'routing',
      title: `远程广告拦截规则 (${adsTagLabel}) 排在本地强制直连白名单 (direct) 之前`,
      detail: `${adsTagLabel} 可能误杀微信 HTTPDNS / QQ 核心长连接等域名；将 direct 白名单前置到广告规则之前即可免误杀且随时支持热放行。`,
      fixable: 'hoist-direct-before-ads'
    });
  }
  if (adsRejectIdx !== -1 && ((lastCnRouteIdx !== -1 && adsRejectIdx > lastCnRouteIdx) || (fakeIpRuleIdx !== -1 && adsRejectIdx > fakeIpRuleIdx))) {
    issues.push({
      id: 'ads-rule-too-late',
      severity: 'warning',
      category: 'routing',
      title: `广告拦截路由规则 (#${adsRejectIdx + 1}) 位于国内/FakeIP 规则之后`,
      detail: '使用 HTTPDNS 或嗅探的国内 App 广告会先命中 cn/cnip/198.18.0.0/15 放行，导致路由层去广告失效；建议上移至分流规则前部。',
      fixable: 'hoist-ads-reject'
    });
  }

  const urltestMissingExclude = outbounds.filter(
    (o: any) =>
      o?.type === 'urltest' &&
      (o?.use_all_providers || toStringArray(o?.providers).length > 0 || toStringArray(o?.outbound_providers).length > 0) &&
      !o?.include &&
      !o?.exclude
  );
  if (urltestMissingExclude.length > 0) {
    issues.push({
      id: 'urltest-missing-exclude',
      severity: 'warning',
      category: 'routing',
      title: `${urltestMissingExclude.length} 个全局自动测速组未过滤「官网/剩余流量」提示节点`,
      detail: `策略组（${urltestMissingExclude.map((o: any) => o.tag).join('、')}）未配置 exclude 正则，若机场首节点为假节点可能被选为最低延迟导致断流。`,
      fixable: 'add-urltest-exclude'
    });
  }

  const clashSecret = String(cfg.experimental?.clash_api?.secret || '').trim();
  const clashPublic = isPublicListenAddr(clashCtrl) && !clashSecret;
  const nativeApiPublic = Array.isArray(cfg.services) && cfg.services.some(
    (s: any) => s?.type === 'api' && (!s.listen || isPublicListenAddr(s.listen)) && !String(s.secret || '').trim()
  );
  if (clashPublic || nativeApiPublic) {
    issues.push({
      id: 'public-api-no-secret',
      severity: 'warning',
      category: 'security',
      title: '控制面板 API 监听全网卡 (0.0.0.0 / ::) 且未设置密钥 (secret="")',
      detail: '在公共 Wi-Fi 或公网 IPv6 下，同网段设备可直接免密访问控制面板；建议收敛绑定到 127.0.0.1 或设置 secret。',
      fixable: 'lock-api-loopback'
    });
  }

  const dohPubSrv = dnsServers.find((s: any) => s?.server === 'doh.pub' || (typeof s?.address === 'string' && s.address.includes('doh.pub')));
  const aliQuicSrv = dnsServers.find((s: any) => s?.tag === 'alidns-quic' || s?.server === 'dns.alidns.com');
  if (dohPubSrv?.tag && aliQuicSrv?.tag) {
    const usesDohPubForCn = dnsRules.some((r: any) => toStringArray(r?.rule_set).includes('cn') && r?.server === dohPubSrv.tag);
    if (usesDohPubForCn) {
      issues.push({
        id: 'doh-pub-rate-limit',
        severity: 'info',
        category: 'dns',
        title: `国内大规则集 cn 使用免费公网 ${dohPubSrv.tag} (doh.pub)，高并发下易触发 429 限流`,
        detail: `并发 A+AAAA 查询时 doh.pub 易返回 HTTP 429；建议切为已配置的 ${aliQuicSrv.tag}。`,
        fixable: 'prefer-alidns-cn'
      });
    }
  }

  // 3b. Cross-layer DNS vs Route boomerang mismatch
  const proxyRuleSetsInRoute = ['proxy', 'gfw', 'domain-ai', 'geosite-geolocation-!cn'].filter((tag) =>
    allRouteConds.some((r: any) => toStringArray(r?.rule_set).includes(tag) && r?.outbound && !directTags.includes(r.outbound))
  );
  if (proxyRuleSetsInRoute.length > 0 && dnsRules.length > 0) {
    const cnDnsIdx = dnsRules.findIndex((r: any) => {
      const rs = collectNestedRuleArray(r, 'rule_set').map((x) => x.toLowerCase());
      const sfx = collectNestedRuleArray(r, 'domain_suffix').map((x) => x.toLowerCase());
      return (rs.includes('cn') || rs.includes('geosite-cn') || sfx.includes('.cn')) && typeof r?.server === 'string';
    });
    if (cnDnsIdx !== -1) {
      const coveredBeforeCn = dnsRules.slice(0, cnDnsIdx).some((r: any) =>
        collectNestedRuleArray(r, 'rule_set').some((t) => proxyRuleSetsInRoute.includes(t))
      );
      const hasProxyOrFakeDns = dnsServers.some((srv: any) => srv?.type === 'fakeip' || (srv?.detour && !directTags.includes(srv.detour)));
      if (!coveredBeforeCn && hasProxyOrFakeDns) {
        issues.push({
          id: 'dns-cn-proxy-mismatch',
          severity: 'warning',
          category: 'dns',
          title: `DNS 规则中的国内 cn 分流 (#${cnDnsIdx + 1}) 早于代理规则集 (${proxyRuleSetsInRoute.join('/')})，易引发跨国折返死锁`,
          detail: '部分双栖域名（如 Google Play 下载域名）同时存在于 cn 与 gfw 规则集中，建议在 cn DNS 规则前前置代理规则集走 FakeIP/远端解析。',
          fixable: 'fix-dns-proxy-front'
        });
      }
    }
  }

  const roIdx = routeRules.findIndex((r: any) => r?.action === 'route-options');
  if (roIdx !== -1 && lastCnRouteIdx !== -1 && roIdx > lastCnRouteIdx && !routeRules.slice(roIdx + 1).some((r: any) => typeof r?.outbound === 'string')) {
    issues.push({
      id: 'dead-trailing-route-options',
      severity: 'warning',
      category: 'routing',
      title: `route-options 规则 (#${roIdx + 1}) 位于主分流规则末尾，处于无效死位置`,
      detail: 'route-options 属于非终结选项动作，排在所有出站规则之后无法作用于已匹配连接，建议移除。',
      fixable: 'remove-dead-route-options'
    });
  }

  // 4. 1.11–1.15 Deprecation & Modernization checks
  const tunIn = inbounds.find((i: any) => i?.type === 'tun');
  const hasDepTunStack = Boolean(tunIn && 'stack' in tunIn);
  const hasDepIndepCache = Boolean(cfg.dns && 'independent_cache' in cfg.dns);
  const hasDepStoreRdrc = Boolean(cfg.experimental?.cache_file && 'store_rdrc' in cfg.experimental.cache_file);
  const hasLegacyDnsOutbound = outbounds.some((o: any) => o?.type === 'dns');
  if (hasDepTunStack || hasDepIndepCache || hasDepStoreRdrc || hasLegacyInboundSniff || hasLegacyDns || hasLegacyDnsOutbound) {
    const parts: string[] = [];
    if (hasDepTunStack) parts.push('tun.stack');
    if (hasDepIndepCache) parts.push('dns.independent_cache');
    if (hasDepStoreRdrc) parts.push('cache_file.store_rdrc');
    if (hasLegacyInboundSniff) parts.push('inbounds[].sniff');
    if (hasLegacyDns) parts.push('1.11 dns.servers[].address');
    if (hasLegacyDnsOutbound) parts.push('outbounds[type=dns]');
    issues.push({
      id: 'dep-legacy-fields',
      severity: 'warning',
      category: 'deprecation',
      title: `检测到旧版弃用字段 (${parts.join(' / ')})`,
      detail: 'sing-box 1.14 / 1.15 已将 sniff 迁入 route.rules action、启用乐观 DNS 缓存与内置 sing-tun 栈，可一键升级。',
      fixable: 'modernize-114'
    });
  }

  // 5. Windows Anti-cheat checks
  const ebpfIn = inbounds.find((i: any) => i?.type === 'ebpf');
  const isAndroidConfig = Boolean(box4 || ebpfIn || allRouteConds.some((r) => r.package_name));
  const hasProcessRule = [...allDnsConds, ...allRouteConds].some(
    (r) => r.process_name || r.process_path || r.process_path_regex
  );
  const antiCheatSafe = isAndroidConfig || !(tunIn?.strict_route === true || cfg.route?.find_process === true || hasProcessRule);
  if (!antiCheatSafe) {
    const canAutoFix = tunIn?.strict_route === true || cfg.route?.find_process === true;
    issues.push({
      id: 'anticheat-warn',
      severity: 'warning',
      category: 'anticheat',
      title: 'Windows 游戏反作弊保护未完全开启',
      detail: canAutoFix
        ? '检测到 tun.strict_route=true、route.find_process=true 或 process_name 规则，Windows 玩反作弊游戏时可能触发 WFP 冲突。'
        : '检测到规则中包含 process_name/process_path 匹配，Windows 反作弊游戏场景建议改用域名/IP 规则替代。',
      fixable: canAutoFix ? 'enable-anticheat' : undefined
    });
  }

  // 5b. eBPF local interception missing cnip bypass_rule_set
  if (ebpfIn && ebpfIn?.local?.enabled !== false) {
    const curBypassRs = toStringArray(ebpfIn?.local?.bypass_rule_set);
    const cnipCand = ['cnip', 'geoip-cn', 'cn-ip'].find((t) => ruleSetSet.has(t));
    if (curBypassRs.length === 0 && cnipCand) {
      issues.push({
        id: 'ebpf-missing-bypass-ruleset',
        severity: 'warning',
        category: 'routing',
        title: `ebpf-in 未开启 local.bypass_rule_set: ["${cnipCand}"] 内核直通旁路`,
        detail: '在无 IPv6 出口的 Wi-Fi 下，ebpf-in 接管国内双栈 IPv6 后可能破坏内核 0ms ENETUNREACH 秒回落 IPv4 机制；开启内核级 cnip 旁路即可解决。',
        fixable: 'add-ebpf-cnip-bypass'
      });
    }
  }

  // 6. Box4 cross-file inbound & port checks
  if (box4) {
    const method = (box4.proxyMethod || '').toUpperCase();
    const tproxyIn = inbounds.find((i: any) => i?.type === 'tproxy');
    if (ebpfIn) {
      if (method !== 'CORE' && box4.rawProxyModeNum !== 3 && !tproxyIn) {
        issues.push({
          id: 'box4-ebpf-tproxy-conflict',
          severity: 'warning',
          category: 'box4',
          title: `已启用 ebpf-in 内核直连入站，但 box4 仍处于 ${method} 模式 (PROXY_MODE=${box4.rawProxyModeNum ?? 0})`,
          detail: `box.tproxy 仍会挂载 iptables 规则至空端口 :${box4.tproxyPort ?? 1536}；建议一键将 tproxy.conf 切为 PROXY_MODE=3（Core 模式）。`,
          fixable: 'set-box4-core-mode'
        });
      }
    } else if (method === 'TPROXY' || method === 'MIXED') {
      if (!tproxyIn) {
        issues.push({
          id: 'box4-missing-tproxy',
          severity: 'error',
          category: 'box4',
          title: `box4 当前模式为 ${method}，但配置缺少 tproxy 入站`,
          detail: `检测到 ${box4.configFile} 配置端口=${box4.tproxyPort ?? 1536}，缺少对应入站会导致断网。`,
          fixable: 'sync-box4-inbound'
        });
      } else if (box4.tproxyPort && tproxyIn.listen_port !== box4.tproxyPort) {
        issues.push({
          id: 'box4-port-mismatch',
          severity: 'error',
          category: 'box4',
          title: `tproxy 端口与 box4 不一致 (${tproxyIn.listen_port} ≠ ${box4.tproxyPort})`,
          detail: `请将 tproxy 入站的 listen_port 修改为 ${box4.tproxyPort} 以匹配 ${box4.configFile}。`,
          fixable: 'sync-box4-inbound'
        });
      }
    } else if (method === 'REDIRECT') {
      const redirIn = inbounds.find((i: any) => i?.type === 'redirect');
      if (!redirIn || (box4.redirPort && redirIn.listen_port !== box4.redirPort)) {
        issues.push({
          id: 'box4-redir-mismatch',
          severity: 'error',
          category: 'box4',
          title: `box4 为 REDIRECT 模式，需要匹配端口 ${box4.redirPort ?? 9797} 的 redirect 入站`,
          detail: `当前配置未匹配 ${box4.configFile} 的端口设置。`,
          fixable: 'sync-box4-inbound'
        });
      }
    } else if (method === 'TUN' && !tunIn) {
      issues.push({
        id: 'box4-missing-tun',
        severity: 'error',
        category: 'box4',
        title: 'box4 当前模式为 TUN，但配置缺少 tun 入站',
        detail: `建议添加 interface_name="${box4.tunDevice || 'tun0'}" 的 tun 入站。`,
        fixable: 'sync-box4-inbound'
      });
    }
  }

  // 7. Detect IPv6 mode
  const dnsStrat = cfg.dns?.strategy || '';
  const tunAddrs = toStringArray(tunIn?.address);
  const hasTunV6 = tunAddrs.some((a) => a.includes(':'));
  const hasV6RejectRoute = routeRules.some((r: any) => r?.ip_version === 6 && r?.action === 'reject');
  const hasUncondAaaaBlockDns = dnsRules.some(
    (r: any) =>
      !r?.clash_mode &&
      !r?.domain_suffix &&
      !r?.rule_set &&
      toStringArray(r?.query_type).includes('AAAA') &&
      (r?.action === 'predefined' || r?.action === 'reject')
  );

  let ipv6Mode: ConfigAnalysis['ipv6Mode'] = 'custom';
  if (dnsStrat === 'ipv4_only' && (!tunIn || !hasTunV6)) {
    ipv6Mode = 'disabled';
  } else if ((dnsStrat === 'prefer_ipv4' || dnsStrat === 'prefer_ipv6' || !dnsStrat) && hasUncondAaaaBlockDns) {
    ipv6Mode = 'direct-only';
  } else if ((dnsStrat === 'prefer_ipv4' || dnsStrat === 'prefer_ipv6' || !dnsStrat) && !hasV6RejectRoute && !hasUncondAaaaBlockDns && (!tunIn || hasTunV6)) {
    ipv6Mode = 'dual-stack';
  }

  return { ipv6Mode, antiCheatSafe };
}
