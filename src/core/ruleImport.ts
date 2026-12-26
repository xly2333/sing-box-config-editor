import { simulateDomainMatch } from './analyzer';

export type ClassicalTargetField =
  | 'domain_suffix'
  | 'domain'
  | 'domain_keyword'
  | 'domain_regex'
  | 'ip_cidr'
  | 'port'
  | 'package_name'
  | 'process_name';

/**
 * Borrowed from `SubConverter-Extended` / `Toperlock/sing-box-subscribe`:
 * Universal classical rule snippet parser supporting Surge / Quantumult X / Loon `.list`,
 * Clash `payload:` YAML (`+.example.com`, `DOMAIN-SUFFIX,example.com,Proxy`), AdGuard `||example.com^`,
 * `/etc/hosts` lines, and plain domain / IP CIDR lists.
 */
export function parseClassicalRulesText(
  rawInput: string,
  fallbackField: ClassicalTargetField = 'domain_suffix'
): { buckets: Record<ClassicalTargetField, string[]>; count: number } {
  const buckets: Record<ClassicalTargetField, string[]> = {
    domain_suffix: [],
    domain: [],
    domain_keyword: [],
    domain_regex: [],
    ip_cidr: [],
    port: [],
    package_name: [],
    process_name: []
  };
  let count = 0;

  const push = (field: ClassicalTargetField, val: string) => {
    const clean = val.trim();
    if (!clean) return;
    buckets[field].push(clean);
    count++;
  };

  for (const rawLine of rawInput.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//') || line.startsWith(';') || line.startsWith('!')) continue;
    if (/^payload\s*:/i.test(line)) continue;

    // Strip leading YAML list marker `- ` and quotes
    if (line.startsWith('- ')) line = line.slice(2).trim();
    line = line.replace(/^["']|["']$/g, '').trim();
    if (!line) continue;

    // Strip inline comments (` // ...` or ` # ...`) outside regexes
    if (fallbackField !== 'domain_regex' && !line.toUpperCase().startsWith('URL-REGEX') && !line.toUpperCase().startsWith('DOMAIN-REGEX')) {
      line = line.replace(/\s+(?:#|\/\/).*$/, '').trim();
    }

    // Skip AdGuard allowlist (`@@...`) and cosmetic/element hiding rules
    if (line.startsWith('@@') || line.includes('##') || line.includes('#@#')) continue;

    // 1. AdGuard / AdBlock syntax: `||example.com^` (exclude path rules like `||example.com/ad.js`)
    const adg = /^\|\|([a-zA-Z0-9._-]+)\^?(?:\$[^/]*)?$/.exec(line);
    if (adg) {
      push('domain_suffix', adg[1]);
      continue;
    }

    // 2. /etc/hosts syntax: `0.0.0.0 ads1.example.com ads2.example.com`
    const hostsMatch = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1|::)\s+(.+)$/.exec(line);
    if (hostsMatch) {
      const ignored = new Set(['localhost', 'localhost.localdomain', 'broadcasthost', 'ip6-localhost', 'ip6-loopback']);
      for (const h of hostsMatch[1].trim().split(/\s+/)) {
        if (/^[a-zA-Z0-9._-]+$/.test(h) && !ignored.has(h.toLowerCase())) {
          push('domain', h);
        }
      }
      continue;
    }

    // 3. Classical Surge / Clash / QX / Loon comma-separated rule: `TYPE,VALUE[,POLICY][,no-resolve]`
    const commaIdx = line.indexOf(',');
    if (commaIdx > 0) {
      const head = line.slice(0, commaIdx).trim().toUpperCase();
      const rawRest = line.slice(commaIdx + 1).trim();
      if (head === 'DOMAIN-REGEX') {
        // Avoid breaking regex quantifiers like `{1,3}` on comma; strip only clear trailing policy/option tokens
        let expr = rawRest;
        const tailParts = expr.split(',');
        while (tailParts.length > 1) {
          const last = tailParts[tailParts.length - 1].trim();
          const prev = tailParts[tailParts.length - 2];
          if (/^[a-zA-Z0-9_\-\u4e00-\u9fff ]+$/.test(last) && !/\{\d+$/.test(prev.trim())) {
            tailParts.pop();
          } else {
            break;
          }
        }
        expr = tailParts.join(',').trim();
        if (expr) push('domain_regex', expr);
        continue;
      }
      const restParts = rawRest.split(',').map((s) => s.trim());
      const val = restParts[0] || '';
      if (val) {
        if (head === 'DOMAIN-SUFFIX' || head === 'HOST-SUFFIX') { push('domain_suffix', val.replace(/^\./, '')); continue; }
        if (head === 'DOMAIN' || head === 'HOST' || head === 'DOMAIN-FULL') { push('domain', val); continue; }
        if (head === 'DOMAIN-KEYWORD' || head === 'HOST-KEYWORD') { push('domain_keyword', val); continue; }
        if (head === 'HOST-WILDCARD') {
          const rx = '^' + val.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
          push('domain_regex', rx);
          continue;
        }
        if (head === 'IP-CIDR' || head === 'IP-CIDR6' || head === 'IP6-CIDR') {
          push('ip_cidr', val.includes('/') ? val : `${val}/${val.includes(':') ? 128 : 32}`);
          continue;
        }
        if (head === 'DST-PORT' || head === 'PORT') {
          if (/^\d+$/.test(val)) push('port', val);
          continue;
        }
        if (head === 'PROCESS-NAME') {
          // Android package names contain dots without .exe/.app; desktop binaries usually don't or end with .exe
          if (/^[a-z][a-z0-9_]*(\.[a-z0-9_]+){2,}$/i.test(val) && !/\.(exe|bin|sh|app)$/i.test(val)) {
            push('package_name', val);
          } else {
            push('process_name', val);
          }
          continue;
        }
        if (['USER-AGENT', 'URL-REGEX', 'AND', 'OR', 'NOT', 'RULE-SET', 'GEOSITE', 'GEOIP', 'MATCH', 'FINAL'].includes(head)) {
          continue;
        }
      }
    }

    // 4. Clash domain-set wildcard `+.example.com` or `.example.com`
    if (line.startsWith('+.')) {
      push('domain_suffix', line.slice(2));
      continue;
    }
    if (line.startsWith('.') && line.length > 2 && !line.includes('/')) {
      push('domain_suffix', line.slice(1));
      continue;
    }

    // 5. Space/semicolon separated plain tokens (domains, URLs, IPs, ports)
    const tokens = fallbackField === 'domain_regex' ? [line] : line.split(/[,;\s]+/).filter(Boolean);
    for (const tok of tokens) {
      const colonCount = (tok.match(/:/g) || []).length;
      if (fallbackField === 'port' && /^\d+$/.test(tok)) {
        push('port', tok);
      } else if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(tok) || (colonCount >= 2 && /^[0-9a-fA-F:/]+$/.test(tok))) {
        push('ip_cidr', tok.includes('/') ? tok : `${tok}/${tok.includes(':') ? 128 : 32}`);
      } else if (fallbackField !== 'domain_regex') {
        const cleaned = tok.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
        push(fallbackField, cleaned);
      } else {
        push('domain_regex', tok);
      }
    }
  }

  return { buckets, count };
}

export interface CuratedRuleSetItem {
  tag: string;
  label: string;
  category: 'ai' | 'media' | 'social' | 'dev' | 'cn' | 'ads';
  url: string;
  recommendedAction: 'proxy' | 'direct' | 'reject';
}

export const CURATED_REMOTE_RULESETS: CuratedRuleSetItem[] = [
  {
    tag: 'geosite-ai',
    label: 'AI 服务 (OpenAI / Gemini / Claude)',
    category: 'ai',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ai-!cn.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-telegram',
    label: 'Telegram 域名集',
    category: 'social',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-telegram.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geoip-telegram',
    label: 'Telegram IP 段',
    category: 'social',
    url: 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@sing/geo/geoip/telegram.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-youtube',
    label: 'YouTube 视频流',
    category: 'media',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-youtube.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-google',
    label: 'Google & Play 服务',
    category: 'dev',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-google.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-github',
    label: 'GitHub 开发资源',
    category: 'dev',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-github.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-netflix',
    label: 'Netflix 流媒体',
    category: 'media',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-netflix.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-steam',
    label: 'Steam 游戏平台',
    category: 'media',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-steam.srs',
    recommendedAction: 'proxy'
  },
  {
    tag: 'geosite-apple',
    label: 'Apple 服务直连',
    category: 'cn',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-apple.srs',
    recommendedAction: 'direct'
  },
  {
    tag: 'geosite-bilibili',
    label: 'Bilibili 直连',
    category: 'cn',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-bilibili.srs',
    recommendedAction: 'direct'
  },
  {
    tag: 'geosite-category-ads-all',
    label: 'SagerNet 广告拦截库',
    category: 'ads',
    url: 'https://cdn.jsdelivr.net/gh/SagerNet/sing-geosite@rule-set/geosite-category-ads-all.srs',
    recommendedAction: 'reject'
  }
];

export interface MatrixRow {
  label: string;
  sampleTarget: string;
  ruleDnsA: string;
  ruleDnsAAAA: string;
  ruleRoute: string;
  globalRoute: string;
  directRoute: string;
}

/**
 * Borrowed from `riverscn/singbox-confgen`:
 * Automatically evaluates a 5-scenario (Mode × QueryType × Route) behavioral matrix
 * so users can verify domestic direct, overseas proxy, IPv6 AAAA blocking, and Tailscale/LAN behavior at a glance.
 */
export function evaluatePolicyMatrix(
  cfg: Record<string, any> | null,
  localRules: Record<string, any>
): MatrixRow[] {
  if (!cfg) return [];
  const probes: Array<{ label: string; target: string }> = [
    { label: '国内网站 (.cn)', target: 'www.bilibili.com.cn' },
    { label: '海外常规 / AI', target: 'api.openai.com' },
    { label: 'Google Play 下载', target: 'rr1---sn-j5o76n7e.xn--ngstr-lra8j.com' },
    { label: '局域网私有 IP', target: '192.168.1.1' },
    { label: 'Tailscale CGNAT', target: '100.105.104.16' }
  ];

  const pickDns = (target: string, qType: 'A' | 'AAAA') => {
    const res = simulateDomainMatch(cfg, { domain: target, clashMode: 'Rule', queryType: qType, ipVersion: qType === 'AAAA' ? 6 : 4, localRules });
    const hit = res.dnsTrace.filter((s) => s.matched).at(-1);
    return hit ? hit.result.replace('server → ', '') : '-';
  };

  const pickRoute = (target: string, mode: string) => {
    const res = simulateDomainMatch(cfg, { domain: target, clashMode: mode, queryType: 'A', ipVersion: 4, localRules });
    const hits = res.routeTrace.filter((s) => s.matched);
    const term = hits[hits.length - 1];
    return term ? term.result.replace('outbound → ', '').replace('action: ', '') : '-';
  };

  return probes.map((p) => ({
    label: p.label,
    sampleTarget: p.target,
    ruleDnsA: pickDns(p.target, 'A'),
    ruleDnsAAAA: pickDns(p.target, 'AAAA'),
    ruleRoute: pickRoute(p.target, 'Rule'),
    globalRoute: pickRoute(p.target, 'Global'),
    directRoute: pickRoute(p.target, 'Direct')
  }));
}
