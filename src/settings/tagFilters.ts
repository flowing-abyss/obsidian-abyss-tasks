import { normalizeTag, tagComparisonKey, tagHasPrefix } from '../markdown/tagSyntax';
import type { PropertyFilter, TagPropertyFilter } from './types';

function isTagList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((tag: unknown) => typeof tag === 'string' && normalizeTag(tag) === tag)
  );
}
export function invalidTagGroupPrefixes(value: unknown): boolean {
  return value !== undefined && !isTagList(value);
}

export function tagGroupPreference(value: unknown): { tagGroupPrefixes?: string[] } {
  if (!isTagList(value) || value.length === 0) return {};
  return { tagGroupPrefixes: [...value] };
}

/** A branch already includes every explicitly selected descendant. */
export function addGroupingPrefix(tags: readonly string[], tag: string): string[] {
  return tags.some((t) => tagHasPrefix(tag, t))
    ? [...tags]
    : [...tags.filter((t) => !tagHasPrefix(t, tag)), tag];
}

/** First identity slot, last authored clause; unrelated extension fields survive collisions. */
export function normalizeTagFilters(filters: readonly PropertyFilter[]): PropertyFilter[] {
  const result: PropertyFilter[] = [];
  const slots = new Map<string, number>();
  for (const filter of filters) {
    if (filter.type !== 'tag' && filter.type !== 'tag-exclude') {
      result.push(filter);
      continue;
    }
    const key = tagComparisonKey(filter.value);
    const slot = slots.get(key);
    if (slot === undefined) {
      slots.set(key, result.length);
      result.push({ ...filter });
    } else result[slot] = { ...result[slot], ...filter };
  }
  return result;
}

export function upsertTagFilter(
  filters: readonly PropertyFilter[],
  next: TagPropertyFilter,
): PropertyFilter[] {
  const result = normalizeTagFilters(filters);
  const slot = result.findIndex(
    (filter) =>
      (filter.type === 'tag' || filter.type === 'tag-exclude') &&
      tagComparisonKey(filter.value) === tagComparisonKey(next.value),
  );
  if (slot === -1) result.push({ ...next });
  else if (result[slot]?.type !== next.type) result[slot] = { ...result[slot], ...next };
  return result;
}
