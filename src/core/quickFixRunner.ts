import { isRecord } from './analyzerHelpers';
import { insertJsoncArrayItem, parseJsonc } from './jsonc';
import { magicDnsPlan } from './magicDns';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import { blockedDnsOutbounds } from './analyzerRefs';
import {
  addEbpfCnipBypass,
  addUrltestExclude,
  applyAntiCheatShield,
  fixDnsProxyFrontOrder,
  fixFakeipRouteOrder,
  fixShadowedRouteFinal,
  hoistAdsRejectRule,
  hoistDirectBeforeAds,
  lockApiToLoopback,
  modernizeConfig114,
  preferAlidnsForCn,
  removeDeadRouteOptions,
  syncBox4Inbound
} from './presets';
import type { Box4ConfigInfo, LintIssue } from './types';

export function runConfigQuickFix(
  raw: string,
  fix: NonNullable<LintIssue['fixable']>,
  activeBox4: Box4ConfigInfo | null,
  lang: 'zh' | 'en' = 'zh'
): { next: string; message: string; changed: boolean } {
  const cfg = parseJsonc(raw).data;
  if (!isRecord(cfg)) return { next: raw, changed: false, message: '草稿不是有效 JSONC 配置，已保留原文' };
  let next = raw;
  let message = '';

  switch (fix) {
    case 'allow-magicdns': {
      const plan = magicDnsPlan(cfg);
      if (plan?.rule) {
        next = insertJsoncArrayItem(raw, ['route', 'rules'], plan.index, plan.rule);
        message = (lang === 'en' ? en : zh).magicFixed;
      }
      break;
    }
    case 'remove-shadow-route':
      next = fixShadowedRouteFinal(raw);
      message = '已移除遮蔽 route.final 的无条件规则（请检查 Diff 后保存）';
      break;
    case 'enable-anticheat':
      next = applyAntiCheatShield(raw);
      message = '已关闭 strict_route 与 find_process 开启反作弊保护';
      break;
    case 'sync-box4-inbound':
      if (activeBox4) {
        next = syncBox4Inbound(raw, activeBox4);
        message = '已按 box4 配置对齐入站与端口';
      }
      break;
    case 'fix-fakeip-order':
      next = fixFakeipRouteOrder(raw);
      message = '已将 FakeIP 路由规则下移至国内直连规则之后';
      break;
    case 'hoist-ads-reject':
      next = hoistAdsRejectRule(raw);
      message = '已将广告拦截规则上移至主分流规则前方';
      break;
    case 'add-urltest-exclude':
      next = addUrltestExclude(raw);
      message = '已为全局自动测速组补齐提示节点排除正则';
      break;
    case 'lock-api-loopback':
      next = lockApiToLoopback(raw);
      message = '已将免密控制面板 API 收敛绑定至本机 127.0.0.1';
      break;
    case 'prefer-alidns-cn':
      next = preferAlidnsForCn(raw);
      message = '已将国内 cn 规则集 DNS 切换至 alidns-quic';
      break;
    case 'modernize-114':
      next = modernizeConfig114(raw);
      message = '已自动迁移旧版弃用字段';
      break;
    case 'fix-dns-proxy-front':
      next = fixDnsProxyFrontOrder(raw);
      message = '已在国内 cn DNS 规则前前置代理规则集解析';
      break;
    case 'remove-dead-route-options':
      next = removeDeadRouteOptions(raw);
      message = 'route-options 可作用于最终出站，已保留';
      break;
    case 'add-ebpf-cnip-bypass':
      next = addEbpfCnipBypass(raw);
      message = '已为 ebpf-in 开启 local.bypass_rule_set 内核级国内直通';
      break;
    case 'hoist-direct-before-ads':
      next = hoistDirectBeforeAds(raw);
      message = '已将本地 direct 直连白名单移至广告拦截规则之前';
      break;
    case 'set-box4-core-mode':
      message = '此操作由 Box4 设置处理，不修改 JSONC 草稿';
      break;
    default:
      break;
  }

  if (!isRecord(parseJsonc(next).data)) {
    return { next: raw, changed: false, message: '修复结果未通过 JSONC 语法检查，已保留原稿' };
  }
  if (fix === 'modernize-114') {
    const blocked = [...blockedDnsOutbounds(cfg).values()];
    if (blocked.length) message = '已保留仍被引用的 DNS 出站，请手动处理 ' + blocked.join('、');
  }
  return { next, message, changed: next !== raw };
}
