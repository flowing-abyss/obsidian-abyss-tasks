import { extractMarkdownBodyTags } from '../markdown/markdownTagRename';
import type { CalendarSettings, TagGroup } from '../settings/types';
import { normalizeTaskTagInput, observedTaskTags, type TaskNodeSnapshot } from '../tasks';

function catalog(inputs: Set<string>): readonly string[] {
  const normalized: string[] = [];
  for (const input of inputs) {
    const tags = normalizeTaskTagInput(input);
    if (tags !== undefined) for (const tag of tags) normalized.push(tag);
  }
  return observedTaskTags(normalized);
}

function addGroup(inputs: Set<string>, group: TagGroup): void {
  if (group.mode === 'prefix') inputs.add(group.prefix ?? '');
  else for (const tag of group.tags ?? []) inputs.add(tag);
}

/** Collects canonical tags from public root and subtask snapshots in source order. */
export function collectTaskNodeTags(nodes: readonly TaskNodeSnapshot[]): readonly string[] {
  // Common tags can occur on thousands of nodes. Parse each spelling once per render.
  const inputs = new Set<string>();
  for (const { node } of nodes) for (const tag of node.tags) inputs.add(tag);
  return catalog(inputs);
}

/** Builds the assignable catalog from detached observed tags and explicit configuration. */
export function collectTaskTags(
  observedTags: readonly string[],
  settings: CalendarSettings,
  selected: readonly string[] = [],
): readonly string[] {
  const inputs = new Set(selected);
  for (const tag of observedTags) inputs.add(tag);
  for (const tag of settings.pinnedTags) inputs.add(tag);
  for (const tag of settings.archivedTags) inputs.add(tag);
  for (const prefix of settings.archivedTagPrefixes) inputs.add(prefix);
  for (const group of settings.tagGroups) addGroup(inputs, group);
  for (const tag of extractMarkdownBodyTags(settings.taskPrefix)) inputs.add(tag);
  if (settings.inbox.mode !== 'untagged') inputs.add(settings.inbox.tag);
  return catalog(inputs);
}
