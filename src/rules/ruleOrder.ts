export type RuleOrderSide = 'before' | 'after';

/** Reposition one existing entry. A move onto its current boundary keeps the original array. */
export function moveRuleItem<T>(
  items: readonly T[],
  item: T | undefined,
  anchor: T | undefined,
  side: RuleOrderSide,
): readonly T[] {
  if (item === undefined || anchor === undefined || item === anchor) return items;
  const from = items.indexOf(item);
  const at = items.indexOf(anchor);
  const to = at + Number(side === 'after') - Number(from < at);
  if (from < 0 || at < 0 || from === to) return items;
  const next = [...items];
  next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
