export const zh = {
  magicTitle: 'MagicDNS 查询可能被 DNS 劫持规则截获',
  magicDetail: '在首条 DNS 劫持规则前，直连放行 100.100.100.100:53。',
  missingDirect: '请先配置具有唯一标签的 direct 出站。',
  magicFixed: '已在首条 DNS 劫持规则前放行 MagicDNS',
  adsTitle: '广告拦截与放行规则不一致',
  dnsOrder: '请将 DNS 直连白名单移到广告拒绝规则之前。',
  routeOrder: '请将路由广告拒绝规则移到常规 cn / proxy 分流之前。',
  missingDns: '请在 DNS 层补齐路由层的 AllowAds 放行例外。',
  missingRoute: '请在路由层补齐 DNS 层的 AllowAds 放行例外。',
  providerTitle: '请检查重复或未引用的本地 Provider',
  repeatedPath: '多个 Provider 共用同一文件路径，请核对缓存文件。',
  repeatedUrl: '多个 Provider 使用相同的 download_url，请核对重复订阅。',
  unused: (paths: string) => paths + ' 未被当前配置引用，可能与已有订阅重复或已废弃。'
};
