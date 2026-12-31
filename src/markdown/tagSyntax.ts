/** Shared tag validity and derived identity; authored spelling is never rewritten. */
export type TagRenameScope = 'exact' | 'prefix';
export interface TagRenameChange {
  readonly oldTag: string;
  readonly newTag: string;
  readonly scope: TagRenameScope;
}
export const TAG_CHARACTER_SOURCE = String.raw`[\u200D\p{L}\p{M}\p{N}\p{Pc}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F-]`;
const VALID_TAG = new RegExp(
  String.raw`^#${TAG_CHARACTER_SOURCE}+(?:/${TAG_CHARACTER_SOURCE}+)*$`,
  'u',
);
export function prefixedTag(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
}
/** A numeric ancestor such as #2026 in #2026/work is a path, even if not a standalone tag. */
export function isTagPath(value: string): boolean {
  return VALID_TAG.test(value);
}
export function normalizeTag(value: string): string | null {
  const tag = prefixedTag(value);
  return isTagPath(tag) && !/^\p{N}+$/u.test(tag.slice(1).replace(/\//gu, '')) ? tag : null;
}
export function tagComparisonKey(tag: string): string {
  return tag.toLowerCase();
}
export function sameTag(a: string, b: string): boolean {
  return tagComparisonKey(a) === tagComparisonKey(b);
}
export function tagHasPrefix(tag: string, prefix: string): boolean {
  return sameTag(tag, prefix) || tagComparisonKey(tag).startsWith(`${tagComparisonKey(prefix)}/`);
}

/** Match case-folded keys at complete path boundaries. */
export function matchesTagPath(key: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.has(key)) return true;
  for (let i = key.indexOf('/'); i > 0; i = key.indexOf('/', i + 1)) {
    if (allowed.has(key.slice(0, i))) return true;
  }
  return false;
}
