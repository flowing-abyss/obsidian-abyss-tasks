import {
  copyRuleDraft,
  copyRuleEdit,
  emptyRuleFile,
  readRuleFile,
  type PendingRuleArchive,
  type RuleFile,
  type RuleFolder,
  type StoredRule,
} from './ruleFile';
import { moveRuleItem, type RuleOrderSide } from './ruleOrder';
import type { RuleDefinition, RuleIssue } from './ruleSchema';

/** Storage is bound to the plugin-owned rules.JSON in the composition root. */
export interface RuleStoragePort {
  read(): Promise<string | null>;
  write(expected: string | null, content: string): Promise<void>;
}
/** A compare-and-write refusal proves that this attempt did not produce the observed bytes. */
export class RuleStorageConflict extends Error {}

export interface RulesStoreState extends RuleFile {
  readonly ready: boolean;
  readonly saved: boolean;
  readonly error?: string;
}

export type RulesStoreEvent = 'rules' | 'groups' | 'counts' | 'archive' | 'storage';

interface GroupAssignment {
  ruleId: string;
  revision: number;
}

function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeTree(child);
  }
  return value;
}

function failure(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function withoutEmptyGroups(file: RuleFile): RuleFile {
  const members = new Set(file.rules.map((entry) => entry.definition.groupId));
  const groups = file.groups.filter((group) => members.has(group.id));
  return groups.length === file.groups.length ? file : { ...file, groups };
}

function editedFolder(
  draft: RuleFolder,
  current: RuleFolder | undefined,
  opened: RuleFolder | undefined,
): RuleFolder {
  const submitted = { ...draft, name: draft.name.trim() };
  if (opened === undefined) return { ...current, ...submitted };
  if (current === undefined) throw Error('This group was removed. Reopen the Rules library.');
  const next = { ...current };
  for (const key of ['name', 'description', 'icon'] as const) {
    const value = submitted[key] ?? '';
    const original = opened[key] ?? '';
    if (value === original) continue;
    const latest = current[key] ?? '';
    if (latest !== original && latest !== value)
      throw Error(`The group ${key} changed in another view. Reopen the group to review it.`);
    next[key] = value;
  }
  return next;
}

function withFixCounts(file: RuleFile, increments: ReadonlyMap<string, number>): RuleFile {
  const rules = file.rules.map((entry) => {
    const amount = increments.get(entry.definition.id);
    if (amount === undefined || amount === 0) return entry;
    const runCount = entry.runCount + amount;
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(runCount))
      throw Error('Invalid rule run count.');
    return { ...entry, runCount };
  });
  return rules.some((entry, index) => entry !== file.rules[index]) ? { ...file, rules } : file;
}

function countsSince(
  expected: string | null,
  actual: string | null,
): Map<string, number> | undefined {
  if (expected === actual) return undefined;
  const before = readRuleFile(expected),
    after = readRuleFile(actual);
  const omitCounts = (file: RuleFile): string =>
    JSON.stringify({ ...file, rules: file.rules.map((r) => ({ ...r, runCount: 0 })) });
  if (omitCounts(before) !== omitCounts(after)) return undefined;
  const increments = new Map<string, number>();
  for (const [index, entry] of after.rules.entries()) {
    const increase = entry.runCount - (before.rules[index]?.runCount ?? 0);
    if (increase < 0) return undefined;
    if (increase > 0) increments.set(entry.definition.id, increase);
  }
  return increments.size > 0 ? increments : undefined;
}

export class RulesStore {
  private file_abyssPrivate = freezeTree(emptyRuleFile());
  private raw: string | null = null;
  private unconfirmed_abyssPrivate:
    | {
        expected: string | null;
        content: string;
        counts: ReadonlyMap<string, number> | undefined;
      }
    | undefined;
  private ready_abyssPrivate = false;
  private closed_abyssPrivate = false;
  private error_abyssPrivate: string | undefined;
  private version_abyssPrivate = 0;
  private savedVersion_abyssPrivate = 0;
  private tail = Promise.resolve();
  private loading_abyssPrivate: Promise<void> | undefined;
  private readonly editors_abyssPrivate = new Map<string, symbol>();
  private readonly listeners_abyssPrivate = new Set<(event: RulesStoreEvent) => void>();

  constructor(
    private readonly port_abyssPrivate: RuleStoragePort,
    private readonly validate_abyssPrivate: (rule: RuleDefinition) => readonly RuleIssue[],
  ) {}

  get state(): RulesStoreState {
    return {
      ...this.file_abyssPrivate,
      ready: this.ready_abyssPrivate && !this.closed_abyssPrivate,
      saved: this.version_abyssPrivate === this.savedVersion_abyssPrivate,
      ...(this.error_abyssPrivate === undefined ? {} : { error: this.error_abyssPrivate }),
    };
  }

  subscribe(listener: (event: RulesStoreEvent) => void): () => void {
    this.listeners_abyssPrivate.add(listener);
    return () => this.listeners_abyssPrivate.delete(listener);
  }

  load(): Promise<void> {
    if (this.ready_abyssPrivate) return Promise.resolve();
    this.loading_abyssPrivate ??= this.read().finally(() => {
      this.loading_abyssPrivate = undefined;
    });
    return this.loading_abyssPrivate;
  }

  private async read(): Promise<void> {
    try {
      const bytes = await this.port_abyssPrivate.read();
      const file = readRuleFile(bytes);
      if (this.closed_abyssPrivate) return;
      const grouped = withoutEmptyGroups(file);
      this.file_abyssPrivate = freezeTree(grouped);
      this.raw = bytes;
      this.ready_abyssPrivate = true;
      this.error_abyssPrivate = undefined;
      if (grouped !== file) {
        this.version_abyssPrivate++;
        await this.save();
      }
    } catch (cause) {
      this.error_abyssPrivate = failure(cause);
      throw cause;
    } finally {
      this.notify_abyssPrivate('storage');
    }
  }

  private requireReady_abyssPrivate(): void {
    if (this.closed_abyssPrivate || !this.ready_abyssPrivate)
      throw Error(this.error_abyssPrivate ?? 'Rules are not available.');
  }

  private notify_abyssPrivate(event: RulesStoreEvent): void {
    for (const listener of this.listeners_abyssPrivate) listener(event);
  }

  private changed_abyssPrivate(file: RuleFile, event: RulesStoreEvent): Promise<void> {
    this.file_abyssPrivate = freezeTree(withoutEmptyGroups(file));
    this.version_abyssPrivate++;
    // Disabling or deleting a rule takes effect before a pending worker can commit.
    this.notify_abyssPrivate(event);
    return this.save();
  }

  private save(): Promise<void> {
    const requested = this.version_abyssPrivate;
    return this.enqueue_abyssPrivate(async () => {
      if (requested <= this.savedVersion_abyssPrivate) return;
      const writing = this.version_abyssPrivate;
      try {
        this.raw = await this.writeCurrent_abyssPrivate();
        this.savedVersion_abyssPrivate = writing;
        this.error_abyssPrivate = undefined;
      } catch (cause) {
        this.error_abyssPrivate = failure(cause);
        throw cause;
      } finally {
        this.notify_abyssPrivate('storage');
      }
    });
  }

  private enqueue_abyssPrivate(operation: () => Promise<void>): Promise<void> {
    const work = this.tail.then(operation);
    // The returned operation rejects. Later operations must still be able to retry.
    this.tail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  private async writeCurrent_abyssPrivate(): Promise<string> {
    await this.resolveUnconfirmed_abyssPrivate();
    const file = this.file_abyssPrivate;
    try {
      return await this.persist_abyssPrivate(this.raw, file);
    } catch (cause) {
      // Only a compare-and-write refusal proves another owner produced the increment.
      if (!(cause instanceof RuleStorageConflict)) throw cause;
      const current = await this.port_abyssPrivate.read(),
        delta = countsSince(this.raw, current);
      if (delta === undefined) throw cause;
      return await this.persist_abyssPrivate(current, withFixCounts(file, delta), delta);
    }
  }

  private async persist_abyssPrivate(
    expected: string | null,
    file: RuleFile,
    counts?: ReadonlyMap<string, number>,
  ): Promise<string> {
    const content = `${JSON.stringify(file, null, 2)}\n`;
    try {
      await this.writeConfirmed_abyssPrivate(expected, content);
    } catch (cause) {
      if (!(cause instanceof RuleStorageConflict))
        this.unconfirmed_abyssPrivate = { expected, content, counts };
      throw cause;
    }
    if (counts !== undefined)
      this.file_abyssPrivate = freezeTree(withFixCounts(this.file_abyssPrivate, counts));
    return content;
  }

  private async resolveUnconfirmed_abyssPrivate(): Promise<void> {
    const pending = this.unconfirmed_abyssPrivate;
    if (pending === undefined) return;
    const observed = await this.port_abyssPrivate.read();
    if (observed === pending.content) {
      this.raw = observed;
      if (pending.counts !== undefined)
        this.file_abyssPrivate = freezeTree(withFixCounts(this.file_abyssPrivate, pending.counts));
    } else if (observed !== pending.expected) {
      throw Error('Could not confirm the previous save. Reload Rules to review rules.JSON.');
    }
    this.unconfirmed_abyssPrivate = undefined;
  }

  private async readConfirmation_abyssPrivate(): Promise<string | null> {
    try {
      return await this.port_abyssPrivate.read();
    } catch {
      return await this.port_abyssPrivate.read();
    }
  }

  private async writeConfirmed_abyssPrivate(expected: string | null, text: string): Promise<void> {
    try {
      await this.port_abyssPrivate.write(expected, text);
    } catch (cause) {
      if (
        cause instanceof RuleStorageConflict ||
        (await this.readConfirmation_abyssPrivate()) !== text
      )
        throw cause;
    }
  }

  /** Counter and rule work can join the configuration save already in the queue. */
  whenSettled(): Promise<void> {
    return this.tail;
  }

  async retry(): Promise<void> {
    if (!this.ready_abyssPrivate) return this.load();
    this.requireReady_abyssPrivate();
    await this.save();
  }

  private get(id: string, revision?: number): StoredRule {
    this.requireReady_abyssPrivate();
    const entry = this.file_abyssPrivate.rules.find((item) => item.definition.id === id);
    if (entry === undefined || (revision !== undefined && entry.revision !== revision)) {
      throw Error('This rule changed. Reopen its current version.');
    }
    return entry;
  }

  private assertValid_abyssPrivate(definition: RuleDefinition): void {
    const issue = this.validate_abyssPrivate(definition)[0];
    if (issue !== undefined) throw Error(issue.message);
  }

  private async replace_abyssPrivate(
    entry: StoredRule,
    event: RulesStoreEvent,
  ): Promise<StoredRule> {
    await this.changed_abyssPrivate(
      {
        ...this.file_abyssPrivate,
        rules: this.file_abyssPrivate.rules.map((item) =>
          item.definition.id === entry.definition.id ? entry : item,
        ),
      },
      event,
    );
    return entry;
  }

  async addRule(
    definition: RuleDefinition,
    companions: readonly RuleDefinition[] = [],
  ): Promise<StoredRule> {
    this.requireReady_abyssPrivate();
    const ids = new Set(this.file_abyssPrivate.rules.map((r) => r.definition.id));
    const create = (rule: RuleDefinition): StoredRule => {
      if (ids.has(rule.id)) throw Error('This rule already exists.');
      ids.add(rule.id);
      return { definition: copyRuleDraft(rule), revision: 1, enabled: false, runCount: 0 };
    };
    const entry = create(definition);
    await this.changed_abyssPrivate(
      {
        ...this.file_abyssPrivate,
        rules: [...this.file_abyssPrivate.rules, entry, ...companions.map(create)],
      },
      'rules',
    );
    return entry;
  }

  /** A symbol identifies a manual editor. A complete assistant edit is validated immediately. */
  async editRule(
    definition: RuleDefinition,
    expected: number,
    editor?: symbol,
  ): Promise<StoredRule> {
    const entry = this.get(definition.id, expected);
    if (editor === undefined) this.assertValid_abyssPrivate(definition);
    const semanticsChanged =
      JSON.stringify([entry.definition.when, entry.definition.then]) !==
      JSON.stringify([definition.when, definition.then]);
    const activeEditor = this.editors_abyssPrivate.get(definition.id);
    if (semanticsChanged && activeEditor !== undefined && activeEditor !== editor) {
      throw Error('This rule is being edited in another view.');
    }
    const pause = semanticsChanged && entry.enabled && editor !== undefined;
    const updated = copyRuleEdit(entry.definition, definition);
    if (pause) this.editors_abyssPrivate.set(definition.id, editor);
    return await this.replace_abyssPrivate(
      {
        ...entry,
        definition: updated,
        revision: entry.revision + 1,
        enabled: entry.enabled && !pause,
      },
      'rules',
    );
  }

  async applyCheckedRule(
    definition: RuleDefinition,
    expected: number,
    owner?: symbol,
  ): Promise<StoredRule> {
    const lease = this.editors_abyssPrivate.get(definition.id);
    // A checked change can join its own paused draft. Other views keep their lease.
    if (lease === undefined || lease !== owner) return await this.editRule(definition, expected);
    this.assertValid_abyssPrivate(definition);
    return await this.editRule(definition, expected, owner);
  }

  async finishEditing(id: string, editor: symbol): Promise<void> {
    if (this.editors_abyssPrivate.get(id) !== editor) return;
    const entry = this.get(id);
    this.editors_abyssPrivate.delete(id);
    if (this.validate_abyssPrivate(entry.definition).length === 0)
      await this.setEnabled(id, entry.revision, true);
  }

  async setEnabled(id: string, expected: number, enabled: boolean): Promise<StoredRule> {
    const entry = this.get(id, expected);
    if (enabled) this.assertValid_abyssPrivate(entry.definition);
    this.editors_abyssPrivate.delete(id);
    return await this.replace_abyssPrivate(
      { ...entry, enabled, revision: entry.revision + 1 },
      'rules',
    );
  }

  async moveRule(id: string, anchorId: string, side: RuleOrderSide): Promise<void> {
    const current = this.file_abyssPrivate;
    const rules = moveRuleItem(current.rules, this.get(id), this.get(anchorId), side);
    if (rules !== current.rules) await this.changed_abyssPrivate({ ...current, rules }, 'rules');
    else if (!this.state.saved) await this.save();
  }

  async removeRule(id: string, expected: number): Promise<void> {
    if (this.get(id, expected).pendingArchive !== undefined)
      throw Error('Inspect the pending archive and resume it before deleting this rule.');
    this.editors_abyssPrivate.delete(id);
    await this.changed_abyssPrivate(
      {
        ...this.file_abyssPrivate,
        rules: this.file_abyssPrivate.rules.filter((entry) => entry.definition.id !== id),
      },
      'rules',
    );
  }

  private alreadyAssigned(
    assign: GroupAssignment | undefined,
    current: RuleFolder | undefined,
    next: RuleFolder,
  ): boolean {
    if (assign === undefined || current === undefined) return false;
    const entry = this.get(assign.ruleId);
    return (
      entry.revision === assign.revision + 1 &&
      entry.definition.groupId === current.id &&
      JSON.stringify(current) === JSON.stringify(next)
    );
  }

  async putGroup(group: RuleFolder, assign?: GroupAssignment, opened?: RuleFolder): Promise<void> {
    this.requireReady_abyssPrivate();
    if (group.id.length === 0 || group.name.trim().length === 0) throw Error('Enter a group name.');
    const current = this.file_abyssPrivate.groups.find((item) => item.id === group.id);
    const next = { ...editedFolder(group, current, opened) };
    if (next.icon === '') delete next.icon;
    if (this.alreadyAssigned(assign, current, next)) {
      await this.save();
      return;
    }
    const groups =
      current === undefined
        ? [...this.file_abyssPrivate.groups, next]
        : this.file_abyssPrivate.groups.map((item) => (item === current ? next : item));
    const entry = assign === undefined ? undefined : this.get(assign.ruleId, assign.revision);
    if (current === undefined && entry === undefined)
      throw Error('Choose a rule for the new group.');
    const rules = this.file_abyssPrivate.rules.map((rule) =>
      rule === entry
        ? {
            ...rule,
            definition: { ...rule.definition, groupId: group.id },
            revision: rule.revision + 1,
          }
        : rule,
    );
    await this.changed_abyssPrivate({ ...this.file_abyssPrivate, groups, rules }, 'groups');
  }

  async recordFixes(increments: ReadonlyMap<string, number>): Promise<void> {
    this.requireReady_abyssPrivate();
    const next = withFixCounts(this.file_abyssPrivate, increments);
    if (next !== this.file_abyssPrivate) await this.changed_abyssPrivate(next, 'counts');
  }

  /** A running wave may acknowledge its last native commit after the plugin has unloaded. */
  counterWriter(): (increments: ReadonlyMap<string, number>) => Promise<void> {
    this.requireReady_abyssPrivate();
    return (increments) =>
      this.closed_abyssPrivate
        ? this.enqueue_abyssPrivate(() => this.recordLateFixes_abyssPrivate(increments))
        : this.recordFixes(increments);
  }

  private async recordLateFixes_abyssPrivate(
    increments: ReadonlyMap<string, number>,
  ): Promise<void> {
    await this.resolveUnconfirmed_abyssPrivate();
    // A replacement lifetime can commit independent fixes between the read and guarded write.
    for (let attempt = 0; ; attempt++) {
      const raw = await this.port_abyssPrivate.read(),
        file = readRuleFile(raw),
        next = withFixCounts(withoutEmptyGroups(file), increments);
      if (next === file) return;
      try {
        await this.writeConfirmed_abyssPrivate(raw, `${JSON.stringify(next, null, 2)}\n`);
        return;
      } catch (error) {
        if (attempt >= 2 || !(error instanceof RuleStorageConflict)) throw error;
      }
    }
  }

  async beginArchive(id: string, expected: number, pending: PendingRuleArchive): Promise<void> {
    const entry = this.get(id, expected);
    if (!entry.enabled || entry.pendingArchive !== undefined)
      throw Error('This archive is paused or awaiting recovery.');
    await this.replace_abyssPrivate({ ...entry, pendingArchive: { ...pending } }, 'archive');
  }

  /** Called after a confirmed native result or explicit inspection of the same pending copy. */
  async resumeArchive(id: string, token: string, expected?: number): Promise<void> {
    const entry = this.get(id, expected);
    if (entry.pendingArchive?.token !== token)
      throw Error('The pending archive changed. Reopen the rule.');
    const resumed = { ...entry };
    delete resumed.pendingArchive;
    await this.replace_abyssPrivate(resumed, 'archive');
  }

  dispose(): void {
    this.closed_abyssPrivate = true;
    this.editors_abyssPrivate.clear();
    this.listeners_abyssPrivate.clear();
  }
}
