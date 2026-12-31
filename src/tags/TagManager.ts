// src/tags/TagManager.ts
import type { App, TFile } from 'obsidian';
import {
  sameTag,
  tagComparisonKey,
  tagHasPrefix,
  type TagRenameChange,
} from '../markdown/tagSyntax';
import { beginSettingsSave, latestSettingsSaveRevision } from '../settings/settingsSaveRevision';
import type { CalendarSettings, TagGroup } from '../settings/types';
import { normalizeTaskTagInput } from '../tasks';
import {
  normalizeTagPrefix,
  prefixForDiscoveredGroupId,
  type EffectiveTagGroup,
} from './effectiveTagGroups';
import { normalizeTag, transformMarkdownTags, type TagRenameScope } from './markdownTagRename';
import {
  editTagAppearance,
  moveTagAppearances,
  planAppearanceMoves,
  tagGroupFromEffective,
  type AppearanceMove,
  type TagAppearanceChange,
} from './tagAppearanceSettings';

export type VaultTagRenameResult =
  | {
      readonly type: 'ok';
      readonly changedFiles: readonly string[];
    }
  | {
      readonly type: 'partial';
      readonly changedFiles: readonly string[];
      readonly failedFiles: readonly string[];
    }
  | {
      readonly type: 'settings-error';
      readonly changedFiles: readonly string[];
      readonly failedFiles: readonly string[];
    }
  | {
      readonly type: 'invalid';
      readonly reason:
        | 'invalid-tag'
        | 'same-tag'
        | 'view-state-conflict'
        | 'view-state-unavailable'
        | 'tag-appearance-conflict';
    };

function replaceSettingTag(
  value: string,
  oldTag: string,
  newTag: string,
  scope: TagRenameScope,
): string {
  if (sameTag(value, oldTag)) return newTag;
  if (scope === 'prefix' && tagHasPrefix(value, oldTag)) {
    return `${newTag}/${value.split('/').slice(oldTag.split('/').length).join('/')}`;
  }
  return value;
}

function replaceConfiguredTag(
  value: string,
  oldTag: string,
  newTag: string,
  scope: TagRenameScope,
): string {
  const normalized = normalizeTaskTagInput(value);
  const tag = normalized?.length === 1 ? normalized[0] : undefined;
  if (tag === undefined) return value;
  const updated = replaceSettingTag(tag, oldTag, newTag, scope);
  return updated === tag ? value : updated;
}

function replaceConfiguredPrefix(
  value: string,
  oldTag: string,
  newTag: string,
  scope: TagRenameScope,
): string {
  const prefix = normalizeTagPrefix(value);
  if (prefix === undefined) return value;
  const tag = `#${prefix}`;
  const updated = replaceSettingTag(tag, oldTag, newTag, scope);
  return updated === tag ? value : updated.slice(1);
}

function uniqueInOrder(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

interface SettingsRenameUpdate {
  readonly changed: boolean;
  readonly rollback: () => void;
}

interface AppearanceSave {
  readonly previous: TagGroup[];
  readonly previousRevision: number;
  revision: number;
  failed: boolean;
}

export interface SelectedListState {
  applyTagRename(change: TagRenameChange): void;
}
export interface TagRenameViewStatePort {
  check(change: TagRenameChange): 'ready' | 'conflict' | 'unavailable';
  apply(change: TagRenameChange, applyLive: () => void): Promise<void>;
}
export class TagGroupValidationError extends Error {
  constructor() {
    super('Enter a valid tag without empty segments or a trailing slash.');
    this.name = 'TagGroupValidationError';
  }
}

interface PreparedTagRename {
  readonly file: TFile;
  readonly transform: (content: string) => string;
}

interface TagRenameFilesResult {
  readonly changedFiles: string[];
  readonly failedFiles: string[];
}

interface SettingListUpdate {
  readonly current: readonly string[];
  readonly apply: (values: string[]) => void;
  readonly latest: () => readonly string[];
  readonly replace: (value: string) => string;
  readonly rollbacks: Array<() => void>;
}

function updateSettingList(context: SettingListUpdate): void {
  const { current, apply, latest, replace, rollbacks } = context;
  const updated = uniqueInOrder(current.map(replace));
  if (sameValues(updated, current)) return;
  const applied = [...updated];
  apply(updated);
  rollbacks.push(() => {
    if (sameValues(latest(), applied)) apply([...current]);
  });
}

interface TagGroupRenameContext {
  readonly settings: CalendarSettings;
  readonly replace: (value: string) => string;
  readonly replacePrefix: (value: string) => string;
  readonly scope: TagRenameScope;
}

function updateTagGroups(context: TagGroupRenameContext, rollbacks: Array<() => void>): void {
  const { settings, replace, replacePrefix, scope } = context;
  for (const group of settings.tagGroups) {
    if (updateManualTagGroup(group, replace, rollbacks)) continue;
    updatePrefixTagGroup(group, replacePrefix, scope, rollbacks);
  }
}

export interface TagGroupUpdate {
  readonly name?: string;
  readonly color?: string | undefined;
  readonly mode?: TagGroup['mode'];
  readonly prefix?: string | undefined;
  readonly tags?: string[] | undefined;
}

interface TagGroupSnapshot {
  readonly name: string;
  readonly color: string | undefined;
  readonly mode: TagGroup['mode'];
  readonly prefix: string | undefined;
  readonly tags: string[] | undefined;
}

function snapshotTagGroup(group: TagGroup): TagGroupSnapshot {
  return {
    name: group.name,
    color: group.color,
    mode: group.mode,
    prefix: group.prefix,
    tags: group.tags === undefined ? undefined : [...group.tags],
  };
}

function applyTagGroupUpdate(group: TagGroup, update: TagGroupUpdate): void {
  Object.assign(group, update);
  if ('color' in update && update.color === undefined) delete group.color;
  if ('prefix' in update && update.prefix === undefined) delete group.prefix;
  if ('tags' in update && update.tags === undefined) delete group.tags;
  else if (update.tags !== undefined) group.tags = [...update.tags];
}

function restoreOptionalString(
  group: TagGroup,
  key: 'color' | 'prefix',
  expected: string | undefined,
  previous: string | undefined,
): void {
  if (group[key] !== expected) return;
  if (previous === undefined) delete group[key];
  else group[key] = previous;
}

function rollbackTagGroupUpdate(
  group: TagGroup,
  update: TagGroupUpdate,
  previous: TagGroupSnapshot,
): void {
  if (update.name !== undefined && group.name === update.name) group.name = previous.name;
  if ('color' in update) restoreOptionalString(group, 'color', update.color, previous.color);
  if (update.mode !== undefined && group.mode === update.mode) group.mode = previous.mode;
  if ('prefix' in update) restoreOptionalString(group, 'prefix', update.prefix, previous.prefix);
  rollbackTagGroupTags(group, update.tags, previous.tags);
}

function rollbackTagGroupTags(
  group: TagGroup,
  expected: string[] | undefined,
  previous: string[] | undefined,
): void {
  if (expected === undefined || !sameValues(group.tags ?? [], expected)) return;
  if (previous === undefined) delete group.tags;
  else group.tags = previous;
}

function updateManualTagGroup(
  group: TagGroup,
  replace: (value: string) => string,
  rollbacks: Array<() => void>,
): boolean {
  if (group.mode !== 'manual' || group.tags == null) return false;
  const previous = group.tags;
  const updated = uniqueInOrder(
    previous.flatMap((value) => {
      const tags = normalizeTaskTagInput(value);
      if (tags === undefined) return [value];
      const renamed = tags.map(replace);
      return sameValues(tags, renamed) ? [value] : renamed;
    }),
  );
  if (sameValues(updated, previous)) return true;
  const applied = [...updated];
  group.tags = updated;
  rollbacks.push(() => {
    if (group.tags != null && sameValues(group.tags, applied)) group.tags = previous;
  });
  return true;
}

function updatePrefixTagGroup(
  group: TagGroup,
  replacePrefix: (value: string) => string,
  scope: TagRenameScope,
  rollbacks: Array<() => void>,
): void {
  if (
    scope !== 'prefix' ||
    group.mode !== 'prefix' ||
    group.prefix === undefined ||
    group.prefix.length === 0
  ) {
    return;
  }
  const previous = group.prefix;
  const updated = replacePrefix(previous);
  if (updated === previous) return;
  group.prefix = updated;
  rollbacks.push(() => {
    if (group.prefix === updated) group.prefix = previous;
  });
}

function updateTagSettings(
  settings: CalendarSettings,
  { oldTag, newTag, scope }: TagRenameChange,
  moves: readonly AppearanceMove[],
): SettingsRenameUpdate {
  const replaceReference = (value: string): string =>
    replaceConfiguredTag(value, oldTag, newTag, scope);
  const replacePrefix = (value: string): string =>
    replaceConfiguredPrefix(value, oldTag, newTag, scope);
  const rollbacks: Array<() => void> = [];
  const applyPinnedTags = (values: string[]): void => {
    settings.pinnedTags = values;
  };
  const applyArchivedTags = (values: string[]): void => {
    settings.archivedTags = values;
  };
  const applyArchivedTagPrefixes = (values: string[]): void => {
    settings.archivedTagPrefixes = values;
  };

  updateSettingList({
    current: settings.pinnedTags,
    apply: applyPinnedTags,
    latest: () => settings.pinnedTags,
    replace: replaceReference,
    rollbacks,
  });
  updateSettingList({
    current: settings.archivedTags,
    apply: applyArchivedTags,
    latest: () => settings.archivedTags,
    replace: replaceReference,
    rollbacks,
  });
  updateSettingList({
    current: settings.archivedTagPrefixes,
    apply: applyArchivedTagPrefixes,
    latest: () => settings.archivedTagPrefixes,
    replace: (prefix) => replaceConfiguredPrefix(prefix, oldTag, newTag, scope),
    rollbacks,
  });
  updateTagGroups(
    {
      settings,
      replace: (tag) => replaceSettingTag(tag, oldTag, newTag, scope),
      replacePrefix,
      scope,
    },
    rollbacks,
  );

  const previousGroups = settings.tagGroups;
  const renamed = moveTagAppearances(settings, moves);
  if (renamed !== previousGroups) {
    settings.tagGroups = renamed;
    rollbacks.push(() => {
      if (settings.tagGroups === renamed) settings.tagGroups = previousGroups;
    });
  }

  const previousInboxTag = settings.inbox.tag;
  const nextInboxTag = replaceReference(previousInboxTag);
  if (nextInboxTag !== previousInboxTag) {
    settings.inbox.tag = nextInboxTag;
    rollbacks.push(() => {
      if (settings.inbox.tag === nextInboxTag) settings.inbox.tag = previousInboxTag;
    });
  }

  const previousTaskPrefix = settings.taskPrefix;
  const nextTaskPrefix = transformMarkdownTags(previousTaskPrefix, oldTag, newTag, scope);
  if (nextTaskPrefix !== previousTaskPrefix) {
    settings.taskPrefix = nextTaskPrefix;
    rollbacks.push(() => {
      if (settings.taskPrefix === nextTaskPrefix) settings.taskPrefix = previousTaskPrefix;
    });
  }

  return {
    changed: rollbacks.length > 0,
    rollback: () => {
      for (const rollback of rollbacks) rollback();
    },
  };
}

export class TagManager {
  private renameQueue: Promise<void> = Promise.resolve();
  private readonly selectedListStates = new Set<SelectedListState>();
  private readonly appearanceSaves = new WeakMap<TagGroup[], AppearanceSave>();

  constructor(
    private readonly app: App,
    private readonly settings: CalendarSettings,
    private readonly saveSettings: () => Promise<void>,
    private readonly tagViewState: TagRenameViewStatePort,
  ) {}

  registerSelectedListState(state: SelectedListState): () => void {
    this.selectedListStates.add(state);
    return () => {
      this.selectedListStates.delete(state);
    };
  }

  /**
   * Zero-friction manual tag: creates a manual TagGroup holding one tag derived
   * from the name. Nested/prefix tags remain a settings-time configuration.
   */
  async createManualGroup(name: string): Promise<void> {
    const label = name.trim();
    if (label.length === 0) return;
    const slug = label.toLowerCase().replace(/\s+/g, '-');
    if (slug.length === 0) return;
    const tag = normalizeTag(slug);
    if (tag === null) throw new TagGroupValidationError();
    // Collision-proof id (length-based ids repeat after add/delete cycles).
    const base = `group-${slug}`;
    let id = base;
    let n = 2;
    while (this.settings.tagGroups.some((g) => g.id === id)) id = `${base}-${n++}`;
    await this.addGroup({ id, name: label, mode: 'manual', tags: [tag] });
  }

  async addGroup(group: TagGroup): Promise<void> {
    if (this.settings.tagGroups.some((candidate) => candidate.id === group.id)) return;
    const previous = this.settings.tagGroups;
    const applied = [...previous, group];
    this.settings.tagGroups = applied;
    await this.persistMutation(() => {
      if (this.settings.tagGroups === applied) this.settings.tagGroups = previous;
    });
  }

  async deleteGroup(groupId: string): Promise<void> {
    if (!this.settings.tagGroups.some((candidate) => candidate.id === groupId)) return;
    const previous = this.settings.tagGroups;
    const applied = previous.filter((candidate) => candidate.id !== groupId);
    this.settings.tagGroups = applied;
    await this.persistMutation(() => {
      if (this.settings.tagGroups === applied) this.settings.tagGroups = previous;
    });
  }

  async pinTag(tag: string): Promise<void> {
    if (this.settings.pinnedTags.some((candidate) => sameTag(candidate, tag))) return;
    const previous = this.settings.pinnedTags;
    const applied = [...previous, tag];
    this.settings.pinnedTags = applied;
    await this.persistMutation(() => {
      if (this.settings.pinnedTags === applied) this.settings.pinnedTags = previous;
    });
  }

  async unpinTag(tag: string): Promise<void> {
    const idx = this.settings.pinnedTags.findIndex((candidate) => sameTag(candidate, tag));
    if (idx < 0) return;
    const previous = this.settings.pinnedTags;
    const applied = previous.filter((candidate) => !sameTag(candidate, tag));
    this.settings.pinnedTags = applied;
    await this.persistMutation(() => {
      if (this.settings.pinnedTags === applied) this.settings.pinnedTags = previous;
    });
  }

  async reorderPinnedTags(
    draggedTag: string,
    targetTag: string,
    placement: 'before' | 'after',
  ): Promise<void> {
    const previous = this.settings.pinnedTags;
    const from = previous.findIndex((candidate) => sameTag(candidate, draggedTag));
    const target = previous.findIndex((candidate) => sameTag(candidate, targetTag));
    if (from < 0 || target < 0 || from === target) return;

    const applied = [...previous];
    const [dragged] = applied.splice(from, 1);
    if (dragged === undefined) return;
    const targetAfterRemoval = applied.findIndex((candidate) => sameTag(candidate, targetTag));
    applied.splice(targetAfterRemoval + (placement === 'after' ? 1 : 0), 0, dragged);
    if (applied.every((tag, index) => tag === previous[index])) return;

    this.settings.pinnedTags = applied;
    await this.persistMutation(() => {
      if (this.settings.pinnedTags === applied) this.settings.pinnedTags = previous;
    });
  }

  async archiveTag(tag: string): Promise<void> {
    if (this.settings.archivedTags.some((candidate) => sameTag(candidate, tag))) return;
    const previousArchived = this.settings.archivedTags;
    const previousPinned = this.settings.pinnedTags;
    const appliedArchived = [...previousArchived, tag];
    const appliedPinned = previousPinned.filter((candidate) => !sameTag(candidate, tag));
    this.settings.archivedTags = appliedArchived;
    this.settings.pinnedTags = appliedPinned;
    await this.persistMutation(() => {
      if (this.settings.archivedTags === appliedArchived)
        this.settings.archivedTags = previousArchived;
      if (this.settings.pinnedTags === appliedPinned) this.settings.pinnedTags = previousPinned;
    });
  }

  async unarchiveTag(tag: string): Promise<void> {
    const idx = this.settings.archivedTags.findIndex((candidate) => sameTag(candidate, tag));
    if (idx < 0) return;
    const previous = this.settings.archivedTags;
    const applied = previous.filter((candidate) => !sameTag(candidate, tag));
    this.settings.archivedTags = applied;
    await this.persistMutation(() => {
      if (this.settings.archivedTags === applied) this.settings.archivedTags = previous;
    });
  }

  async archiveGroup(group: EffectiveTagGroup): Promise<void> {
    const configured = this.settings.tagGroups.find((candidate) => candidate.id === group.id);
    if (configured !== undefined) {
      if (configured.archived === true) return;
      const previous = configured.archived;
      configured.archived = true;
      await this.persistMutation(() => {
        if (configured.archived !== true) return;
        if (previous === undefined) delete configured.archived;
        else configured.archived = previous;
      });
      return;
    }
    if (group.mode === 'manual') {
      const tag = group.tags?.[0];
      if (tag !== undefined) await this.archiveTag(tag);
      return;
    }
    const prefix = group.prefix;
    if (
      prefix === undefined ||
      this.settings.archivedTagPrefixes.some(
        (candidate) => normalizeTagPrefix(candidate) === prefix,
      )
    ) {
      return;
    }
    const previous = this.settings.archivedTagPrefixes;
    const applied = [...previous, prefix];
    this.settings.archivedTagPrefixes = applied;
    await this.persistMutation(() => {
      if (this.settings.archivedTagPrefixes === applied)
        this.settings.archivedTagPrefixes = previous;
    });
  }

  async unarchiveGroup(groupId: string): Promise<void> {
    const configured = this.settings.tagGroups.find((candidate) => candidate.id === groupId);
    if (configured !== undefined) {
      if (configured.archived !== true) return;
      configured.archived = false;
      await this.persistMutation(() => {
        if (configured.archived === false) configured.archived = true;
      });
      return;
    }
    const prefix = prefixForDiscoveredGroupId(groupId);
    if (prefix === undefined) return;
    const previous = this.settings.archivedTagPrefixes;
    const applied = previous.filter((candidate) => normalizeTagPrefix(candidate) !== prefix);
    if (applied.length === previous.length) return;
    this.settings.archivedTagPrefixes = applied;
    await this.persistMutation(() => {
      if (this.settings.archivedTagPrefixes === applied)
        this.settings.archivedTagPrefixes = previous;
    });
  }

  async updateGroup(group: EffectiveTagGroup, update: TagGroupUpdate): Promise<void> {
    const previousGroups = this.settings.tagGroups;
    const existing = previousGroups.find((candidate) => candidate.id === group.id);
    const target = existing ?? tagGroupFromEffective(group);
    const previous = snapshotTagGroup(target);
    applyTagGroupUpdate(target, update);
    const promoted = existing === undefined;
    const appliedGroups = promoted ? [...previousGroups, target] : previousGroups;
    if (promoted) this.settings.tagGroups = appliedGroups;
    await this.persistMutation(() => {
      if (promoted) {
        if (this.settings.tagGroups === appliedGroups) this.settings.tagGroups = previousGroups;
        return;
      }
      rollbackTagGroupUpdate(target, update, previous);
    });
  }

  async updateTagAppearance(
    group: EffectiveTagGroup,
    tag: string,
    change: TagAppearanceChange,
  ): Promise<void> {
    const normalized = normalizeTag(tag);
    if (normalized === null) throw new TagGroupValidationError();
    const previous = this.settings.tagGroups;
    const next = editTagAppearance(previous, group, tagComparisonKey(normalized), change);
    if (next === previous) return;
    this.settings.tagGroups = next;
    const previousRevision = latestSettingsSaveRevision(this.settings);
    const save = { previous, previousRevision, revision: previousRevision, failed: false };
    this.appearanceSaves.set(next, save);
    try {
      const pending = this.persistSettings();
      save.revision = latestSettingsSaveRevision(this.settings);
      await pending;
      this.appearanceSaves.delete(next);
    } catch (error) {
      save.failed = true;
      this.rollbackAppearanceSaves();
      throw error;
    }
  }

  // Each save snapshots all prior edits. Unwind consecutive failures up to a confirmed
  // snapshot or an unrelated save. An older pending edit can still settle either way.
  private rollbackAppearanceSaves(): void {
    const revision = latestSettingsSaveRevision(this.settings);
    let save = this.appearanceSaves.get(this.settings.tagGroups);
    if (save?.revision !== revision) return;
    while (save.failed) {
      this.settings.tagGroups = save.previous;
      const older = this.appearanceSaves.get(save.previous);
      if (older?.revision !== save.previousRevision) return;
      older.revision = revision;
      save = older;
    }
  }

  async reorderGroups(
    draggedId: string,
    targetId: string,
    effective: readonly EffectiveTagGroup[],
  ): Promise<void> {
    if (draggedId === targetId) return;
    const from = effective.findIndex((group) => group.id === draggedId);
    const to = effective.findIndex((group) => group.id === targetId);
    if (from < 0 || to < 0) return;
    const previous = this.settings.tagGroups;
    const desired = [...effective];
    const [dragged] = desired.splice(from, 1);
    if (dragged === undefined) return;
    desired.splice(to, 0, dragged);

    const configured = new Map(previous.map((group) => [group.id, group]));
    let persistedEnd = desired.findIndex((group) => group.id === draggedId);
    for (let index = 0; index < desired.length; index++) {
      const group = desired[index];
      if (group !== undefined && configured.has(group.id)) {
        persistedEnd = Math.max(persistedEnd, index);
      }
    }
    const persistedIds = new Set(desired.slice(0, persistedEnd + 1).map((group) => group.id));
    const next = [
      ...desired
        .slice(0, persistedEnd + 1)
        .map((group) => configured.get(group.id) ?? tagGroupFromEffective(group)),
      ...previous.filter((group) => !persistedIds.has(group.id)),
    ];
    this.settings.tagGroups = next;
    await this.persistMutation(() => {
      if (this.settings.tagGroups === next) this.settings.tagGroups = previous;
    });
  }

  async renameTagExact(oldTag: string, newTag: string): Promise<VaultTagRenameResult> {
    return this.enqueueRename(() => this.renameAcrossVault(oldTag, newTag, 'exact'));
  }

  async renameTagPrefix(oldPrefix: string, newPrefix: string): Promise<VaultTagRenameResult> {
    return this.enqueueRename(() => this.renameAcrossVault(oldPrefix, newPrefix, 'prefix'));
  }

  private enqueueRename(
    operation: () => Promise<VaultTagRenameResult>,
  ): Promise<VaultTagRenameResult> {
    const result = this.renameQueue.then(operation, operation);
    this.renameQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private persistSettings(): Promise<void> {
    beginSettingsSave(this.settings);
    return this.saveSettings();
  }

  private async persistMutation(rollback: () => void): Promise<void> {
    let saveRevision = latestSettingsSaveRevision(this.settings);
    try {
      const pendingSave = this.persistSettings();
      saveRevision = latestSettingsSaveRevision(this.settings);
      await pendingSave;
    } catch (error) {
      if (latestSettingsSaveRevision(this.settings) === saveRevision) rollback();
      throw error;
    }
  }

  private async prepareVaultRenames(
    oldTag: string,
    newTag: string,
    scope: TagRenameScope,
  ): Promise<{ readonly prepared: PreparedTagRename[]; readonly failedFiles: string[] }> {
    const prepared: PreparedTagRename[] = [];
    const failedFiles: string[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      try {
        const content = await this.app.vault.cachedRead(file);
        const transform = (latest: string): string =>
          transformMarkdownTags(latest, oldTag, newTag, scope);
        if (transform(content) !== content) prepared.push({ file, transform });
      } catch {
        failedFiles.push(file.path);
      }
    }
    return { prepared, failedFiles };
  }

  private async applyVaultRenames(
    prepared: readonly PreparedTagRename[],
    failedFiles: string[],
  ): Promise<string[]> {
    const changedFiles: string[] = [];
    for (const { file, transform } of prepared) {
      try {
        const changeState = { changed: false };
        await this.app.vault.process(file, (content) => {
          const updated = transform(content);
          changeState.changed = updated !== content;
          return updated;
        });
        if (changeState.changed) changedFiles.push(file.path);
      } catch {
        failedFiles.push(file.path);
      }
    }
    return changedFiles;
  }

  private async persistRenameSettings(
    settingsUpdate: SettingsRenameUpdate,
    files: TagRenameFilesResult,
  ): Promise<VaultTagRenameResult | undefined> {
    if (!settingsUpdate.changed) return undefined;
    let saveRevision = latestSettingsSaveRevision(this.settings);
    try {
      const pendingSave = this.persistSettings();
      saveRevision = latestSettingsSaveRevision(this.settings);
      await pendingSave;
      return undefined;
    } catch {
      if (latestSettingsSaveRevision(this.settings) === saveRevision) settingsUpdate.rollback();
      return { type: 'settings-error', ...files };
    }
  }

  private checkRename(change: TagRenameChange): VaultTagRenameResult | undefined {
    const check = this.tagViewState.check(change);
    if (check === 'ready') return undefined;
    return {
      type: 'invalid',
      reason: check === 'conflict' ? 'view-state-conflict' : 'view-state-unavailable',
    };
  }

  private async renameAcrossVault(
    oldValue: string,
    newValue: string,
    scope: TagRenameScope,
  ): Promise<VaultTagRenameResult> {
    const oldTag = normalizeTag(oldValue);
    const newTag = normalizeTag(newValue);
    if (oldTag === null || newTag === null) return { type: 'invalid', reason: 'invalid-tag' };
    if (oldTag === newTag) return { type: 'invalid', reason: 'same-tag' };

    const change = { oldTag, newTag, scope };
    const blocked = this.checkRename(change);
    if (blocked !== undefined) return blocked;
    const preparation = await this.prepareVaultRenames(oldTag, newTag, scope);
    const { failedFiles } = preparation;
    const planMoves = (): AppearanceMove[] | undefined =>
      planAppearanceMoves(this.settings.tagGroups, (key) =>
        replaceSettingTag(key, oldTag, newTag, scope),
      );
    if (planMoves() === undefined) return { type: 'invalid', reason: 'tag-appearance-conflict' };
    const changedFiles = await this.applyVaultRenames(preparation.prepared, failedFiles);

    // Re-read settings in case a user edited an appearance while vault writes were pending.
    const moves = planMoves();
    if (moves === undefined) return { type: 'settings-error', changedFiles, failedFiles };
    const settingsUpdate = updateTagSettings(this.settings, change, moves);
    const settingsError = await this.persistRenameSettings(settingsUpdate, {
      changedFiles,
      failedFiles,
    });
    if (settingsError !== undefined) return settingsError;

    try {
      await this.tagViewState.apply(change, () => {
        for (const state of this.selectedListStates) state.applyTagRename(change);
      });
    } catch (error) {
      console.error('[abyss-tasks] Could not save renamed tag view preferences', error);
      return { type: 'settings-error', changedFiles, failedFiles };
    }

    return failedFiles.length > 0
      ? { type: 'partial', changedFiles, failedFiles }
      : { type: 'ok', changedFiles };
  }
}
