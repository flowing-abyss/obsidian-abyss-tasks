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
import type { RuleDefinition, RuleIssue } from './ruleSchema';

/** Storage is bound to the single plugin-owned automation.json in the composition root. */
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

function withFixCounts(file: RuleFile, increments: ReadonlyMap<string, number>): RuleFile {
  const rules = file.rules.map((entry) => {
    const amount = increments.get(entry.definition.id);
    if (amount === undefined || amount === 0) return entry;
    const runCount = entry.runCount + amount;
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(runCount))
      throw Error('Invalid rule fix count.');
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
  private file = freezeTree(emptyRuleFile());
  private raw: string | null = null;
  private unconfirmed:
    | {
        expected: string | null;
        content: string;
        counts: ReadonlyMap<string, number> | undefined;
      }
    | undefined;
  private ready = false;
  private closed = false;
  private error: string | undefined;
  private version = 0;
  private savedVersion = 0;
  private tail = Promise.resolve();
  private loading: Promise<void> | undefined;
  private readonly editors = new Map<string, symbol>();
  private readonly listeners = new Set<(event: RulesStoreEvent) => void>();

  constructor(
    private readonly port: RuleStoragePort,
    private readonly validate: (rule: RuleDefinition) => readonly RuleIssue[],
  ) {}

  get state(): RulesStoreState {
    return {
      ...this.file,
      ready: this.ready && !this.closed,
      saved: this.version === this.savedVersion,
      ...(this.error === undefined ? {} : { error: this.error }),
    };
  }

  subscribe(listener: (event: RulesStoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  load(): Promise<void> {
    if (this.ready) return Promise.resolve();
    this.loading ??= this.read().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async read(): Promise<void> {
    try {
      const bytes = await this.port.read();
      const file = readRuleFile(bytes);
      if (this.closed) return;
      this.file = freezeTree(file);
      this.raw = bytes;
      this.ready = true;
      this.error = undefined;
    } catch (cause) {
      this.error = failure(cause);
      throw cause;
    } finally {
      this.notify('storage');
    }
  }

  private requireReady(): void {
    if (this.closed || !this.ready) throw Error(this.error ?? 'Rules are not available.');
  }

  private notify(event: RulesStoreEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private changed(file: RuleFile, event: RulesStoreEvent): Promise<void> {
    this.file = freezeTree(file);
    this.version++;
    // Disabling or deleting a rule takes effect before a pending worker can commit.
    this.notify(event);
    return this.save();
  }

  private save(): Promise<void> {
    const requested = this.version;
    return this.enqueue(async () => {
      if (requested <= this.savedVersion) return;
      const writing = this.version;
      try {
        this.raw = await this.writeCurrent();
        this.savedVersion = writing;
        this.error = undefined;
      } catch (cause) {
        this.error = failure(cause);
        throw cause;
      } finally {
        this.notify('storage');
      }
    });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const work = this.tail.then(operation);
    // The returned operation rejects. Later operations must still be able to retry.
    this.tail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  private async writeCurrent(): Promise<string> {
    await this.resolveUnconfirmed();
    const file = this.file;
    try {
      return await this.persist(this.raw, file);
    } catch (cause) {
      // Only a compare-and-write refusal proves another owner produced the increment.
      if (!(cause instanceof RuleStorageConflict)) throw cause;
      const current = await this.port.read(),
        delta = countsSince(this.raw, current);
      if (delta === undefined) throw cause;
      return await this.persist(current, withFixCounts(file, delta), delta);
    }
  }

  private async persist(
    expected: string | null,
    file: RuleFile,
    counts?: ReadonlyMap<string, number>,
  ): Promise<string> {
    const content = `${JSON.stringify(file, null, 2)}\n`;
    try {
      await this.writeConfirmed(expected, content);
    } catch (cause) {
      if (!(cause instanceof RuleStorageConflict)) this.unconfirmed = { expected, content, counts };
      throw cause;
    }
    if (counts !== undefined) this.file = freezeTree(withFixCounts(this.file, counts));
    return content;
  }

  private async resolveUnconfirmed(): Promise<void> {
    const pending = this.unconfirmed;
    if (pending === undefined) return;
    const observed = await this.port.read();
    if (observed === pending.content) {
      this.raw = observed;
      if (pending.counts !== undefined)
        this.file = freezeTree(withFixCounts(this.file, pending.counts));
    } else if (observed !== pending.expected) {
      throw Error('Could not confirm the previous save. Reload Rules to review automation.json.');
    }
    this.unconfirmed = undefined;
  }

  private async readConfirmation(): Promise<string | null> {
    try {
      return await this.port.read();
    } catch {
      return await this.port.read();
    }
  }

  private async writeConfirmed(expected: string | null, text: string): Promise<void> {
    try {
      await this.port.write(expected, text);
    } catch (cause) {
      if (cause instanceof RuleStorageConflict || (await this.readConfirmation()) !== text)
        throw cause;
    }
  }

  async retry(): Promise<void> {
    if (!this.ready) return this.load();
    this.requireReady();
    await this.save();
  }

  private get(id: string, revision?: number): StoredRule {
    this.requireReady();
    const entry = this.file.rules.find((item) => item.definition.id === id);
    if (entry === undefined || (revision !== undefined && entry.revision !== revision)) {
      throw Error('This rule changed. Reopen its current version.');
    }
    return entry;
  }

  private assertValid(definition: RuleDefinition): void {
    const issue = this.validate(definition)[0];
    if (issue !== undefined) throw Error(issue.message);
  }

  private async replace(entry: StoredRule, event: RulesStoreEvent): Promise<StoredRule> {
    await this.changed(
      {
        ...this.file,
        rules: this.file.rules.map((item) =>
          item.definition.id === entry.definition.id ? entry : item,
        ),
      },
      event,
    );
    return entry;
  }

  async addRule(definition: RuleDefinition): Promise<StoredRule> {
    this.requireReady();
    if (this.file.rules.some((entry) => entry.definition.id === definition.id))
      throw Error('This rule already exists.');
    const entry = {
      definition: copyRuleDraft(definition),
      revision: 1,
      enabled: false,
      runCount: 0,
    };
    await this.changed({ ...this.file, rules: [...this.file.rules, entry] }, 'rules');
    return entry;
  }

  /** A symbol identifies a manual editor. A complete assistant edit is validated immediately. */
  async editRule(
    definition: RuleDefinition,
    expected: number,
    editor?: symbol,
  ): Promise<StoredRule> {
    const entry = this.get(definition.id, expected);
    if (editor === undefined) this.assertValid(definition);
    const semanticsChanged =
      JSON.stringify([entry.definition.when, entry.definition.then]) !==
      JSON.stringify([definition.when, definition.then]);
    const activeEditor = this.editors.get(definition.id);
    if (semanticsChanged && activeEditor !== undefined && activeEditor !== editor) {
      throw Error('This rule is being edited in another view.');
    }
    const pause = semanticsChanged && entry.enabled && editor !== undefined;
    const updated = copyRuleEdit(entry.definition, definition);
    if (pause) this.editors.set(definition.id, editor);
    return await this.replace(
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
    const lease = this.editors.get(definition.id);
    // A checked change can join its own paused draft. Other views keep their lease.
    if (lease === undefined || lease !== owner) return await this.editRule(definition, expected);
    this.assertValid(definition);
    return await this.editRule(definition, expected, owner);
  }

  async finishEditing(id: string, editor: symbol): Promise<void> {
    if (this.editors.get(id) !== editor) return;
    const entry = this.get(id);
    this.editors.delete(id);
    if (this.validate(entry.definition).length === 0)
      await this.setEnabled(id, entry.revision, true);
  }

  async setEnabled(id: string, expected: number, enabled: boolean): Promise<StoredRule> {
    const entry = this.get(id, expected);
    if (enabled) this.assertValid(entry.definition);
    this.editors.delete(id);
    return await this.replace({ ...entry, enabled, revision: entry.revision + 1 }, 'rules');
  }

  async removeRule(id: string, expected: number): Promise<void> {
    if (this.get(id, expected).pendingArchive !== undefined)
      throw Error('Inspect the pending archive and resume it before deleting this rule.');
    this.editors.delete(id);
    await this.changed(
      { ...this.file, rules: this.file.rules.filter((entry) => entry.definition.id !== id) },
      'rules',
    );
  }

  async putGroup(group: RuleFolder): Promise<void> {
    this.requireReady();
    if (group.id.length === 0 || group.name.trim().length === 0) throw Error('Enter a group name.');
    const current = this.file.groups.find((item) => item.id === group.id);
    const next = { ...current, ...group, name: group.name.trim() };
    const groups =
      current === undefined
        ? [...this.file.groups, next]
        : this.file.groups.map((item) => (item === current ? next : item));
    await this.changed({ ...this.file, groups }, 'groups');
  }

  async recordFixes(increments: ReadonlyMap<string, number>): Promise<void> {
    this.requireReady();
    const next = withFixCounts(this.file, increments);
    if (next !== this.file) await this.changed(next, 'counts');
  }

  /** A running wave may acknowledge its last native commit after the plugin has unloaded. */
  counterWriter(): (increments: ReadonlyMap<string, number>) => Promise<void> {
    this.requireReady();
    return (increments) =>
      this.closed
        ? this.enqueue(() => this.recordLateFixes(increments))
        : this.recordFixes(increments);
  }

  private async recordLateFixes(increments: ReadonlyMap<string, number>): Promise<void> {
    await this.resolveUnconfirmed();
    // A replacement lifetime can commit independent fixes between the read and guarded write.
    for (let attempt = 0; ; attempt++) {
      const raw = await this.port.read(),
        file = readRuleFile(raw),
        next = withFixCounts(file, increments);
      if (next === file) return;
      try {
        await this.writeConfirmed(raw, `${JSON.stringify(next, null, 2)}\n`);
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
    await this.replace({ ...entry, pendingArchive: { ...pending } }, 'archive');
  }

  /** Called after a confirmed native result or explicit inspection of the same pending copy. */
  async resumeArchive(id: string, token: string, expected?: number): Promise<void> {
    const entry = this.get(id, expected);
    if (entry.pendingArchive?.token !== token)
      throw Error('The pending archive changed. Reopen the rule.');
    const resumed = { ...entry };
    delete resumed.pendingArchive;
    await this.replace(resumed, 'archive');
  }

  dispose(): void {
    this.closed = true;
    this.editors.clear();
    this.listeners.clear();
  }
}
