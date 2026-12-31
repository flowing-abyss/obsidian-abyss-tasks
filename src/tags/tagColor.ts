import { tagComparisonKey, tagHasPrefix } from '../markdown/tagSyntax';
import type { TagAppearanceOverride, TagGroup } from '../settings/types';
import { normalizeTaskTagInput } from '../tasks';
import { normalizeTagPrefix, type EffectiveTagGroup } from './effectiveTagGroups';

interface TagAppearance extends TagAppearanceOverride {
  ownColor?: string;
  inheritedColor?: string;
}

interface Match {
  group: TagGroup;
  path: string;
}

function matchingPath(key: string, group: TagGroup): string | undefined {
  if (group.mode === 'manual') {
    // Match the catalog's normalization of legacy lists with several tags in one entry.
    const matches = group.tags?.some(
      (input) =>
        normalizeTaskTagInput(input)?.some((tag) => tagComparisonKey(tag) === key) ?? false,
    );
    return matches === true ? key : undefined;
  }
  const prefix = normalizeTagPrefix(group.prefix ?? '');
  if (prefix === undefined) return undefined;
  const path = tagComparisonKey(`#${prefix}`);
  return tagHasPrefix(key, path) ? path : undefined;
}

function matchesFor(key: string, groups: readonly TagGroup[]): Match[] {
  const matches: Match[] = [];
  let manual = false;
  for (const group of groups) {
    if (manual && group.mode === 'manual') continue;
    const path = matchingPath(key, group);
    if (path === undefined) continue;
    if (group.mode === 'manual') manual = true;
    matches.push({ group, path });
  }
  return matches;
}

export function isTagAppearanceRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function overrideOwner(key: string, matches: readonly Match[]): TagGroup | undefined {
  return matches.find(
    ({ group, path }) =>
      path.length <= key.length && isTagAppearanceRecord(group.tagOverrides?.[key]),
  )?.group;
}

export function tagAppearanceOwner(key: string, groups: readonly TagGroup[]): TagGroup | undefined {
  const matches = matchesFor(key, groups);
  const existing = overrideOwner(key, matches);
  if (existing !== undefined) return existing;
  let nearest: Match | undefined;
  for (const match of matches) {
    if (match.group.mode === 'prefix' && match.path.length > (nearest?.path.length ?? 0))
      nearest = match;
  }
  return nearest?.group ?? matches[0]?.group;
}

function validColor(value: unknown): string | undefined {
  return typeof value === 'string' && /^#(?:[\da-f]{3}){1,2}$/iu.test(value) ? value : undefined;
}

// A manual match has the full key as its path, so it only contributes at that path.
function colorAt(path: string, matches: readonly Match[], ancestor: boolean): string | undefined {
  if (ancestor) {
    const override = validColor(overrideOwner(path, matches)?.tagOverrides?.[path]?.color);
    if (override !== undefined) return override;
  }
  for (const match of matches) {
    if (match.path !== path) continue;
    const color = validColor(match.group.color);
    if (color !== undefined) return color;
  }
  return undefined;
}

function resetColor(key: string, matches: readonly Match[]): string | undefined {
  let path = key;
  while (path.length > 0) {
    const color = colorAt(path, matches, path !== key);
    if (color !== undefined) return color;
    const slash = path.lastIndexOf('/');
    if (slash < 0) break;
    path = path.slice(0, slash);
  }
  return undefined;
}

function resolveAppearance(
  entry: TagAppearanceOverride | undefined,
  inherited: string | undefined,
): TagAppearance {
  const appearance: TagAppearance = {};
  const name = entry?.displayName;
  if (typeof name === 'string' && name.trim() !== '') appearance.displayName = name.trim();
  const own = validColor(entry?.color);
  if (inherited !== undefined) {
    appearance.inheritedColor = inherited;
    appearance.color = inherited;
  }
  if (own !== undefined) {
    appearance.ownColor = own;
    appearance.color = own;
  }
  return appearance;
}

/** Only an explicit color on this tag is cleared by resetting its appearance. */
export function tagAppearanceFor(tag: string, groups: readonly TagGroup[]): TagAppearance {
  if (groups.length === 0) return {};
  const key = tagComparisonKey(tag.startsWith('#') ? tag : `#${tag}`);
  const matches = matchesFor(key, groups);
  if (matches.length === 0) return {};
  const entry = overrideOwner(key, matches)?.tagOverrides?.[key];
  return resolveAppearance(entry, resetColor(key, matches));
}

export function colorForTag(tag: string, tagGroups: TagGroup[]): string | undefined {
  return tagAppearanceFor(tag, tagGroups).color;
}

/** The color for a task's first canonical tag, or undefined if no tag/no matching group. */
export function tagColorFor(
  tags: readonly string[] | undefined,
  tagGroups: TagGroup[],
): string | undefined {
  const first = tags?.[0];
  return first === undefined ? undefined : colorForTag(first, tagGroups);
}

export function tagColorForGroups(
  tag: string,
  groups: readonly EffectiveTagGroup[],
): string | undefined {
  return tagAppearanceFor(tag, groups).color;
}
