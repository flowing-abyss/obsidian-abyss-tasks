import { normalizeTag, tagComparisonKey } from '../markdown/tagSyntax';
import type { CalendarSettings, TagAppearanceOverride, TagGroup } from '../settings/types';
import {
  discoveredTagGroupId,
  resolveEffectiveTagGroups,
  tagMatchesGroup,
  type EffectiveTagGroup,
} from './effectiveTagGroups';
import { isTagAppearanceRecord, tagAppearanceOwner } from './tagColor';

type Overrides = Record<string, TagAppearanceOverride>;

function overrides(group: TagGroup): Overrides {
  return isTagAppearanceRecord(group.tagOverrides) ? group.tagOverrides : {};
}

function overrideEntries(group: TagGroup): Array<[string, TagAppearanceOverride]> {
  return Object.entries(overrides(group)).filter(([, entry]) => isTagAppearanceRecord(entry));
}

export interface TagAppearanceChange {
  displayName?: string | null;
  color?: string | null;
}

export function tagGroupFromEffective(group: EffectiveTagGroup): TagGroup {
  const stored: TagGroup & { origin?: string } = { ...group };
  delete stored.origin;
  if (stored.archived !== true) delete stored.archived;
  if (stored.tags !== undefined) stored.tags = [...stored.tags];
  return stored;
}

function withOverrides(group: TagGroup, next: Overrides): TagGroup {
  const updated = { ...group };
  if (Object.keys(next).length === 0) delete updated.tagOverrides;
  else updated.tagOverrides = next;
  return updated;
}

function editFields(
  previous: TagAppearanceOverride | undefined,
  change: TagAppearanceChange,
): TagAppearanceOverride | undefined {
  const updated = { ...previous };
  for (const field of ['displayName', 'color'] as const) {
    if (change[field] === undefined) continue;
    const value = change[field]?.trim() ?? '';
    if (value === '') delete updated[field];
    else updated[field] = value;
  }
  if (previous?.displayName === updated.displayName && previous?.color === updated.color)
    return undefined;
  return updated;
}

function canPromote(group: EffectiveTagGroup, groups: readonly TagGroup[], key: string): boolean {
  return (
    group.origin === 'discovered' &&
    tagMatchesGroup(key, group) &&
    !groups.some((candidate) => candidate.id === group.id)
  );
}

export function editTagAppearance(
  groups: TagGroup[],
  selected: EffectiveTagGroup,
  key: string,
  change: TagAppearanceChange,
): TagGroup[] {
  const owner = tagAppearanceOwner(key, groups);
  if (owner === undefined && !canPromote(selected, groups, key)) return groups;
  const group = owner ?? tagGroupFromEffective(selected);
  const existing = overrides(group);
  const entry = existing[key];
  const updated = editFields(isTagAppearanceRecord(entry) ? entry : undefined, change);
  if (updated === undefined) return groups;
  const next = { ...existing };
  if (Object.keys(updated).length === 0) delete next[key];
  else next[key] = updated;
  const replacement = withOverrides(group, next);
  if (owner !== undefined)
    return groups.map((candidate) => (candidate === owner ? replacement : candidate));
  return [...groups, replacement];
}

export interface AppearanceMove {
  group: TagGroup;
  from: string;
  to: string;
  entry: TagAppearanceOverride;
}

/** Check the whole branch, including dormant destination keys, before changing any note. */
export function planAppearanceMoves(
  groups: readonly TagGroup[],
  replace: (key: string) => string,
): AppearanceMove[] | undefined {
  const occupied = new Set<string>();
  const targets = new Set<string>();
  const moves: AppearanceMove[] = [];
  for (const group of groups) {
    for (const [from, entry] of overrideEntries(group)) {
      occupied.add(tagComparisonKey(from));
      const to = replace(from);
      const key = tagComparisonKey(to);
      if (
        key === tagComparisonKey(from) ||
        normalizeTag(from) !== from ||
        tagAppearanceOwner(tagComparisonKey(from), [group]) === undefined
      )
        continue;
      if (targets.has(key)) return undefined;
      targets.add(key);
      moves.push({ group, from, to, entry });
    }
  }
  return [...targets].some((key) => occupied.has(key)) ? undefined : moves;
}

// A numeric first segment is valid in #2026/idea but cannot be a prefix on its own.
function standaloneOwner(tag: string, groups: readonly TagGroup[]): TagGroup {
  const preferred = discoveredTagGroupId(tag);
  let id = preferred;
  let suffix = 1;
  while (groups.some((group) => group.id === id)) id = `${preferred}::${suffix++}`;
  return { id, mode: 'manual', name: tag.slice(1), tags: [tag] };
}

/** Membership has already been renamed. Resolve destination groups against those new selectors. */
export function moveTagAppearances(
  settings: CalendarSettings,
  moves: readonly AppearanceMove[],
): TagGroup[] {
  if (moves.length === 0) return settings.tagGroups;
  const discovered = resolveEffectiveTagGroups(
    settings,
    moves.map((move) => move.to),
  )
    .filter((group) => group.origin === 'discovered')
    .map(tagGroupFromEffective);
  const groups = [...settings.tagGroups, ...discovered];
  const drafts = new Map<TagGroup, Overrides>();
  function draft(group: TagGroup): Overrides {
    const next = drafts.get(group) ?? { ...overrides(group) };
    drafts.set(group, next);
    return next;
  }
  for (const move of moves) {
    const key = tagComparisonKey(move.to);
    let owner = tagAppearanceOwner(key, groups);
    if (owner === undefined) {
      owner = standaloneOwner(move.to, groups);
      groups.push(owner);
      discovered.push(owner);
    }
    delete draft(move.group)[move.from];
    draft(owner)[key] = move.entry;
  }
  return [...settings.tagGroups, ...discovered.filter((group) => drafts.has(group))].map(
    (group) => {
      const next = drafts.get(group);
      return next === undefined ? group : withOverrides(group, next);
    },
  );
}
