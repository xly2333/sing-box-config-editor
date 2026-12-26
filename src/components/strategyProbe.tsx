import { RuleInput } from './rulesInputs';

export function StrategyProbe({ activeGroup, update }: {
  activeGroup: Record<string, any>;
  update: (field: string, value: unknown) => void;
}) {
  return (
    <div className="grid-2">
      <div className="grid-2">
        <div className="field">
          <label>测速间隔 (interval)</label>
          <RuleInput label="测速间隔" kind="duration" value={activeGroup.interval} placeholder="10m"
            onCommit={v => update('interval', v)} />
        </div>
        <div className="field">
          <label>空闲休眠 (idle_timeout)</label>
          <RuleInput label="空闲休眠" kind="duration" value={activeGroup.idle_timeout} placeholder="30m0s"
            onCommit={v => update('idle_timeout', v)} />
        </div>
      </div>
      <div className="grid-2">
        <div className="field">
          <label>切换容差 ms (tolerance)</label>
          <RuleInput label="切换容差（毫秒）" kind="tolerance" value={activeGroup.tolerance} placeholder="50"
            onCommit={v => update('tolerance', v)} />
        </div>
        <div className="field">
          <label>测速 URL</label>
          <input aria-label="测速 URL" className="input mono" value={activeGroup.url || ''} placeholder="https://www.gstatic.com/generate_204" onChange={(e) => update('url', e.target.value || undefined)} />
        </div>
      </div>
    </div>
  );
}
