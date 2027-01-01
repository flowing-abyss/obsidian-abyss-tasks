import { prefixedTag, sameTag, tagComparisonKey } from '../../markdown/tagSyntax';
import { isCanonicalTaskTag, parseTaskLineSourceModel } from './taskLineSourceModel';

// Application policy shares the domain's tag identity without crossing outward.
export { sameTag, tagComparisonKey } from '../../markdown/tagSyntax';

function normalizeToken(token: string): string | undefined {
  const body = token.replace(/^#+/u, '');
  if (body.length === 0) return undefined;
  const tag = `#${body}`;
  return isCanonicalTaskTag(tag) ? tag : undefined;
}

/**
 * Normalizes user-facing task-tag input. Empty hash tokens are ignored, while any other invalid
 * token rejects the whole input so callers never partially apply a draft.
 */
export function normalizeTaskTagInput(input: string): readonly string[] | undefined {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.trim().split(/\s+/u)) {
    if (/^#*$/u.test(raw)) continue;
    const tag = normalizeToken(raw);
    if (tag === undefined) return undefined;
    if (seen.has(tagComparisonKey(tag))) continue;
    seen.add(tagComparisonKey(tag));
    tags.push(tag);
  }
  return tags;
}

/** Prepends the configured Markdown fragment without interpreting prose or inline code as tags. */
export function prefixTaskMarkdown(prefix: string, markdown: string): string {
  const normalizedPrefix = prefix.trim();
  return normalizedPrefix.length === 0 ? markdown : `${normalizedPrefix} ${markdown}`;
}

interface TagOccurrence {
  readonly tag: string;
  readonly from: number;
  readonly to: number;
}

function tagOccurrences(source: string, rootLine: boolean): readonly TagOccurrence[] {
  const prefix = rootLine ? '- [ ] ' : '';
  const model = parseTaskLineSourceModel(`${prefix}${source}`);
  if (model === null) return [];
  return (model.occurrences.get('tag') ?? []).map(({ from, to }) => ({
    tag: model.original.slice(from, to),
    from: from - prefix.length,
    to: to - prefix.length,
  }));
}

/** Tags authored by the ordinary creation prefix, in source order. */
export function taskCreationPrefixTags(prefix: string): readonly string[] {
  return [...new Set(tagOccurrences(prefix, true).map((item) => item.tag))];
}

function removeOccurrences(source: string, occurrences: readonly TagOccurrence[]): string {
  let result = source;
  for (const occurrence of [...occurrences].reverse()) {
    let from = occurrence.from;
    let to = occurrence.to;
    if (/[ \t]/u.test(result[to] ?? '')) to += 1;
    else if (/[ \t]/u.test(result[from - 1] ?? '')) from -= 1;
    result = result.slice(0, from) + result.slice(to);
  }
  return result;
}

export interface TaskInboxTagPolicy {
  readonly mode: 'tag' | 'untagged' | 'both';
  readonly tag: string;
  readonly removeTagOnAssign: boolean;
}

/** Resolves the native Inbox creation prefix and optional service tag. */
export function resolveInboxCreationPolicy(
  settings: {
    readonly taskPrefix: string;
    readonly inbox: TaskInboxTagPolicy;
  },
  intent?: 'inbox',
): { readonly prefix: string; readonly serviceTag?: string } | undefined {
  if (intent === undefined) return { prefix: settings.taskPrefix };
  if (settings.inbox.mode === 'untagged') return { prefix: '' };
  const tags = normalizeTaskTagInput(settings.inbox.tag);
  if (tags?.length !== 1 || tags[0] === undefined) return undefined;
  return { prefix: '', serviceTag: tags[0] };
}

/** Final Inbox classification after callers have matched the exact configured tag. */
export function isTaskInboxMember(input: {
  readonly mode: TaskInboxTagPolicy['mode'];
  readonly hasInboxTag: boolean;
  readonly tagCount: number;
  readonly depth: number;
  readonly hasPlanningDate?: boolean;
  readonly excludeDatedTasks?: boolean;
}): boolean {
  if (input.excludeDatedTasks === true && input.hasPlanningDate === true) return false;
  return (
    (input.mode !== 'untagged' && input.hasInboxTag) ||
    (input.mode !== 'tag' && input.depth === 0 && input.tagCount === 0)
  );
}

export function matchesInboxPolicy(
  tags: readonly string[],
  depth: number,
  policy: {
    readonly mode: TaskInboxTagPolicy['mode'];
    readonly serviceTag?: string;
    readonly member: boolean;
    readonly excludeDatedTasks?: boolean;
  },
  hasPlanningDate?: boolean,
): boolean {
  const serviceTag = policy.serviceTag;
  return (
    isTaskInboxMember({
      mode: policy.mode,
      hasInboxTag: serviceTag !== undefined && tags.some((tag) => sameTag(tag, serviceTag)),
      tagCount: tags.length,
      depth,
      ...(hasPlanningDate === undefined ? {} : { hasPlanningDate }),
      ...(policy.excludeDatedTasks === undefined
        ? {}
        : { excludeDatedTasks: policy.excludeDatedTasks }),
    }) === policy.member
  );
}

/** Automatic subtask prefixes follow the owning root's Inbox membership, never descendant tags. */
export function taskPrefixForSubtask(
  prefix: string,
  enabled: boolean,
  rootTags: readonly string[],
  inbox: TaskInboxTagPolicy,
): string {
  if (!enabled) return '';
  const inboxTags = normalizeTaskTagInput(inbox.tag);
  const inboxTag = inboxTags?.length === 1 ? inboxTags[0] : undefined;
  const tagged =
    inbox.mode !== 'untagged' &&
    inboxTag !== undefined &&
    rootTags.some((tag) => sameTag(tag, inboxTag));
  const untagged = inbox.mode !== 'tag' && rootTags.length === 0;
  return tagged || untagged ? '' : prefix;
}

export interface TaskTagChange {
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
  readonly first?: readonly string[];
}

/** Project a tag patch without changing the spelling or dropping repeated source tokens. */
export function taskTagsAfterPatch(
  before: readonly string[],
  patch: TaskTagChange,
): readonly string[] {
  const remove = new Set((patch.remove ?? []).map(prefixedTag).map(tagComparisonKey));
  const remaining = before.filter((tag) => !remove.has(tagComparisonKey(tag)));
  for (const tag of (patch.add ?? []).map(prefixedTag)) {
    if (!remaining.some((candidate) => sameTag(candidate, tag))) remaining.push(tag);
  }
  const first: string[] = [];
  for (const tag of (patch.first ?? []).map(prefixedTag)) {
    const index = remaining.findIndex((candidate) => sameTag(candidate, tag));
    if (index >= 0) first.push(...remaining.splice(index, 1));
  }
  return [...first, ...remaining];
}

export interface TaskCreationTagPolicyResult {
  readonly markdown: string;
  readonly tags?: TaskTagChange;
}

function sourceLines(source: string): readonly string[] {
  const lines: string[] = [];
  let from = 0;
  while (from < source.length) {
    const newline = source.indexOf('\n', from);
    if (newline < 0) {
      lines.push(source.slice(from));
      break;
    }
    lines.push(source.slice(from, newline + 1));
    from = newline + 1;
  }
  return lines;
}

function withoutLineEnding(source: string): { readonly content: string; readonly ending: string } {
  if (source.endsWith('\r\n')) return { content: source.slice(0, -2), ending: '\r\n' };
  if (source.endsWith('\n')) return { content: source.slice(0, -1), ending: '\n' };
  return { content: source, ending: '' };
}

function duplicateOccurrences(occurrences: readonly TagOccurrence[]): readonly TagOccurrence[] {
  const seen = new Set<string>();
  return occurrences.filter(({ tag }) => {
    if (seen.has(tagComparisonKey(tag))) return true;
    seen.add(tagComparisonKey(tag));
    return false;
  });
}

function configuredInboxTag(inbox: TaskInboxTagPolicy): string | undefined {
  if (!inbox.removeTagOnAssign || inbox.mode === 'untagged') return undefined;
  const tags = normalizeTaskTagInput(inbox.tag);
  return tags?.length === 1 ? tags[0] : undefined;
}

function rootTagsAfterInitial(
  occurrences: readonly TagOccurrence[],
  initial: TaskTagChange | undefined,
): ReadonlySet<string> {
  const removed = new Set(initial?.remove ?? []);
  return new Set([
    ...occurrences
      .map(({ tag }) => tag)
      .filter((tag) => ![...removed].some((candidate) => sameTag(candidate, tag))),
    ...(initial?.add ?? []).filter(
      (tag) => ![...removed].some((candidate) => sameTag(candidate, tag)),
    ),
  ]);
}

function linePolicy(
  source: string,
  rootLine: boolean,
  inboxTag: string | undefined,
  initial: TaskTagChange | undefined,
): { readonly markdown: string; readonly removesInbox: boolean } {
  const occurrences = tagOccurrences(source, rootLine);
  const duplicates = duplicateOccurrences(occurrences);
  const tags = rootLine
    ? rootTagsAfterInitial(occurrences, initial)
    : new Set(occurrences.map(({ tag }) => tag));
  const removesInbox = inboxTag !== undefined && [...tags].some((tag) => !sameTag(tag, inboxTag));
  const inboxAlreadyRemoved =
    inboxTag !== undefined && initial?.remove?.some((tag) => sameTag(tag, inboxTag)) === true;
  const inboxOccurrences =
    removesInbox && !inboxAlreadyRemoved
      ? occurrences.filter(({ tag }) => sameTag(tag, inboxTag))
      : [];
  const removals = [
    ...new Map([...duplicates, ...inboxOccurrences].map((item) => [item.from, item])).values(),
  ].sort((left, right) => left.from - right.from);
  return { markdown: removeOccurrences(source, removals), removesInbox };
}

function withoutInitialInbox(
  initial: TaskTagChange,
  inboxTag: string | undefined,
  removesInbox: boolean,
): TaskTagChange {
  if (inboxTag === undefined || !removesInbox) return initial;
  return {
    ...initial,
    ...(initial.add !== undefined && { add: initial.add.filter((tag) => !sameTag(tag, inboxTag)) }),
  };
}

/** Resolves fallback ownership on the composed root, including protected Markdown spanning inputs. */
function withFallbackPrefixTags(
  prefix: string,
  markdown: string,
  initial: TaskTagChange | undefined,
): string {
  const combined = prefixTaskMarkdown(prefix, markdown);
  const prefixEnd = prefix.trim().length;
  const lines = sourceLines(combined);
  const { content, ending } = withoutLineEnding(lines[0] ?? '');
  const occurrences = tagOccurrences(content, true);
  const requestStart = prefixEnd === 0 ? 0 : prefixEnd + 1;
  const authored = occurrences.filter(({ from }) => from >= requestStart);
  if (rootTagsAfterInitial(authored, initial).size === 0) return combined;
  const prefixOwned = occurrences.filter(({ to }) => to <= prefixEnd);
  return `${removeOccurrences(content, prefixOwned)}${ending}${lines.slice(1).join('')}`;
}

/** Applies fallback prefix tags, per-task deduplication, and Inbox removal to task Markdown. */
export function applyTaskCreationTagPolicy(
  prefix: string,
  markdown: string,
  inbox: TaskInboxTagPolicy,
  initial?: TaskTagChange,
): TaskCreationTagPolicyResult {
  const combined = withFallbackPrefixTags(prefix, markdown, initial);
  const inboxTag = configuredInboxTag(inbox);
  let rootRemovesInbox = false;
  const lines = sourceLines(combined).map((line, index) => {
    const { content, ending } = withoutLineEnding(line);
    const result = linePolicy(content, index === 0, inboxTag, index === 0 ? initial : undefined);
    if (index === 0) rootRemovesInbox = result.removesInbox;
    return `${result.markdown}${ending}`;
  });
  return {
    markdown: lines.join(''),
    ...(initial !== undefined && {
      tags: withoutInitialInbox(initial, inboxTag, rootRemovesInbox),
    }),
  };
}
