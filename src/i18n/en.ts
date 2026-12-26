import type { zh } from './zh';

export const en: typeof zh = {
  magicTitle: 'DNS hijacking may intercept MagicDNS queries',
  magicDetail: 'Route 100.100.100.100:53 directly before the first DNS hijack rule.',
  missingDirect: 'First configure a direct outbound with a unique tag.',
  magicFixed: 'Added a MagicDNS exception before the first DNS hijack rule',
  adsTitle: 'Ad blocking and exceptions are inconsistent',
  dnsOrder: 'Move the DNS direct allowlist before the ad blocking rule.',
  routeOrder: 'Move the ad blocking route before general cn / proxy routes.',
  missingDns: 'Add the routing layer’s AllowAds exception to DNS.',
  missingRoute: 'Add the DNS layer’s AllowAds exception to routing.',
  providerTitle: 'Check duplicate or unused local providers',
  repeatedPath: 'Multiple providers share a file path. Check their cache files.',
  repeatedUrl: 'Multiple providers share a download_url. Check for duplicate subscriptions.',
  unused: (paths: string) => 'Provider files unused by this configuration may be duplicates or obsolete. Check ' + paths + '.'
};
