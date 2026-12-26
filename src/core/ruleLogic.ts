import { isRecord } from './analyzerHelpers';

// A partial query leaves some selectors unknown. Only a decisive branch
// can resolve an AND/OR with unknown operands. Invert applies to the group.
export type Match = boolean | undefined;

export function evaluateRule(rule: unknown, leaf: (item: Record<string, any>) => Match): Match {
  if (!isRecord(rule)) return;
  let result: Match;
  if (rule.type === 'logical') {
    if (!Array.isArray(rule.rules) || !rule.rules.length || !['and', 'or'].includes(rule.mode)) return;
    const and = rule.mode === 'and';
    result = and;
    for (const child of rule.rules) {
      const match = evaluateRule(child, leaf);
      if (match === !and) {
        result = match;
        break;
      }
      if (match === undefined) result = undefined;
    }
  } else {
    result = leaf(rule);
  }
  return rule.invert && result !== undefined ? !result : result;
}
