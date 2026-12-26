import { isRecord } from '../core/analyzerHelpers';
import { DNS_STRATEGIES } from '../core/types';
import { RuleInput } from './rulesInputs';

export function RouteDefaults({ route, servers, setRouteField }: {
  route: Record<string, any>;
  servers: string[];
  setRouteField: (subPath: string[], val: unknown) => void;
}) {
  const defResSrv = typeof route.default_domain_resolver === 'string'
    ? route.default_domain_resolver
    : (route.default_domain_resolver?.server || '');
  const defResStrat = typeof route.default_domain_resolver === 'object'
    ? (route.default_domain_resolver?.strategy || '')
    : '';

  return (
    <>
      <div className="field">
        <label>默认域名解析器 (default_domain_resolver)</label>
        <div className="row">
          <select aria-label="默认域名解析器"
            className="select mono"
            style={{ flex: 1 }}
            value={defResSrv}
            onChange={(e) => {
              const srv = e.target.value;
              if (!srv) setRouteField(['default_domain_resolver'], undefined);
              else if (isRecord(route.default_domain_resolver)) setRouteField(['default_domain_resolver', 'server'], srv);
              else setRouteField(['default_domain_resolver'], srv);
            }}
          >
            <option value="">未指定</option>
            {servers.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {defResSrv && (
            <select aria-label="默认域名解析策略"
              className="select mono"
              style={{ width: 118 }}
              value={defResStrat}
              onChange={e => {
                const strategy = e.target.value || undefined;
                if (isRecord(route.default_domain_resolver)) setRouteField(['default_domain_resolver', 'strategy'], strategy);
                else if (strategy) setRouteField(['default_domain_resolver'], { server: defResSrv, strategy });
              }}
            >
              {DNS_STRATEGIES.map((st) => <option key={st} value={st}>{st || '默认策略'}</option>)}
            </select>
          )}
        </div>
      </div>
      <div className="field">
        <label>双栈回退延迟 (default_fallback_delay) & 标记</label>
        <div className="row">
          <RuleInput label="双栈回退延迟" kind="duration" placeholder="如 300ms" style={{ flex: 1 }} value={route.default_fallback_delay}
            onCommit={v => setRouteField(['default_fallback_delay'], v)} />
          <RuleInput label="默认路由标记" kind="mark" placeholder="mark" style={{ width: 92 }} title="route.default_mark"
            value={route.default_mark} onCommit={v => setRouteField(['default_mark'], v)} />
        </div>
      </div>
    </>
  );
}
