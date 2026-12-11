import { tool } from 'ai';
import * as z from 'zod';
import { PRIORITY_LEVELS } from '../../priority';
import { emptyRule, newRuleAction, newRulePredicate } from '../../rules/ruleDraft';
import { copyRuleDraft, type StoredRule } from '../../rules/ruleFile';
import type { PreviewEdits } from '../../rules/rulePreview';
import {
  ruleCatalog,
  type RuleAction,
  type RuleDefinition,
  type RuleField,
  type RuleIssue,
  type RuleStatusCatalog,
} from '../../rules/ruleSchema';
import type { RulesStore } from '../../rules/RuleStore';
import { isRuleDefinition, validateRule } from '../../rules/ruleValidation';
import type { RulePreview } from '../../rules/ruleWork';
import { attachedInfo, replaceParts } from './ruleAssistantContext';

export interface RuleAuthoringPorts {
  store: RulesStore;
  editor?: symbol | undefined;
  statuses(): RuleStatusCatalog;
  id(): string;
  preview(rule: RuleDefinition, signal: AbortSignal, edits?: PreviewEdits): Promise<RulePreview>;
}
const patchFields = [
  'name',
  'description',
  'when',
  'then',
  'appendConditions',
  'appendActions',
  'sample',
  'replaceNodes',
] as const;
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function known<T extends object>(table: T, name: string): name is Extract<keyof T, string> {
  return Object.prototype.hasOwnProperty.call(table, name);
}
function shortText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}
function sampleValue(value: string | number | boolean | null | readonly string[]): unknown {
  if (typeof value === 'string') return shortText(value, 240);
  if (!Array.isArray(value)) return value;
  const items = (value as readonly string[]).slice(0, 6).map((item) => shortText(item, 64));
  if (value.length > items.length) items.push('…');
  return items;
}
// Form controls start blank; the assistant needs examples it can submit to the validator.
const fieldValues: Partial<Record<RuleField, string>> = {
  title: 'Review',
  description: 'Review',
  comment: 'Review',
  recurrence: 'every week',
  filePath: 'Projects/',
  linkedNote: 'Projects',
  tags: '#review',
};
const actionValues: Partial<Record<RuleAction['kind'], { value: string; conditionId?: string }>> = {
  addTag: { value: '#review' },
  removeTag: { value: '#review' },
  setText: { value: 'Ready for review' },
  replace: { conditionId: 'draft', value: 'Reviewed' },
};
function guidance(name: string, statuses: RuleStatusCatalog): object {
  if (name === 'priority' || name === 'setPriority') return { values: PRIORITY_LEVELS };
  if (name === 'status') return { values: statuses };
  if (name === 'category') return { values: ruleCatalog.categories };
  if (name === 'replace')
    return {
      requiredCondition: {
        id: 'draft',
        kind: 'predicate',
        field: 'title',
        op: 'contains',
        value: 'Draft',
      },
    };
  if (name === 'setStatus')
    return {
      values: statuses,
      descendant: {
        id: 'children',
        kind: 'setStatus',
        target: 'descendants',
        value: { defaultFor: 'done' },
      } satisfies RuleAction,
    };
  if (name === 'setDate')
    return {
      modes: ruleCatalog.writeModes,
      latestBlockerDue:
        'Skips the date if a dependency is unresolved or ambiguous, or an unfinished blocker lacks a due date.',
      examples: [
        {
          id: 'after-blockers',
          kind: 'setDate',
          field: 'start',
          mode: 'fill',
          source: { source: 'latestBlockerDue', offset: 1 },
        },
        {
          id: 'parent-due',
          kind: 'setDate',
          field: 'due',
          mode: 'fill',
          source: { source: 'parent', field: 'due' },
        },
      ] satisfies RuleAction[],
    };
  return {};
}
function lookup(name: string, statuses: RuleStatusCatalog): unknown {
  if (known(ruleCatalog.fields, name))
    return {
      operators: ruleCatalog.fields[name],
      ...guidance(name, statuses),
      example: {
        ...newRulePredicate('condition', name, statuses),
        ...(fieldValues[name] === undefined ? {} : { value: fieldValues[name] }),
      },
    };
  if (known(ruleCatalog.actions, name))
    return {
      ...ruleCatalog.actions[name],
      ...guidance(name, statuses),
      example: { ...newRuleAction('action', name, statuses), ...actionValues[name] },
    };
  if (name === 'statusOptions') return statuses;
  if (name === 'relations')
    return {
      relations: ruleCatalog.relations,
      quantifiers: ruleCatalog.quantifiers,
      example: {
        id: 'family',
        kind: 'related',
        relation: 'children',
        quantifier: 'all',
        where: { id: 'done', kind: 'predicate', field: 'category', op: 'equals', value: 'done' },
      },
    };
  if (name === 'dates')
    return {
      fields: ruleCatalog.dates,
      sources: [
        { source: 'fixed', day: '2026-03-10' },
        { source: 'today' },
        { source: 'task', field: 'due' },
        { source: 'parent', field: 'start' },
        { source: 'latestBlockerDue', offset: 1 },
      ],
      modes: ruleCatalog.writeModes,
    };
  throw Error('Unknown lookup name.');
}
function append(existing: unknown, addition: unknown): unknown {
  if (addition === undefined) return existing;
  if (!Array.isArray(existing) || !Array.isArray(addition))
    throw Error('Append operations require an array.');
  return [...(existing as unknown[]), ...(addition as unknown[])];
}
function readPatch(patch: string, creating: boolean): Record<string, unknown> {
  const input: unknown = JSON.parse(patch);
  if (object(input) && 'enabled' in input) {
    if (!creating || input['enabled'] !== false)
      throw Error('Change enablement in the Rules panel.');
    delete input['enabled'];
  }
  if (!object(input) || Object.keys(input).some((k) => !patchFields.some((p) => p === k)))
    throw Error(
      'Use name, description, when, then, appendConditions, appendActions, replaceNodes or sample.',
    );
  if (
    input['replaceNodes'] !== undefined &&
    (input['when'] !== undefined || input['then'] !== undefined)
  )
    throw Error('Edit by ID or replace a full section in a separate check.');
  return input;
}
function rootCondition(requested: unknown, rootId: string): unknown {
  if (!object(requested) || (requested['kind'] !== 'predicate' && requested['kind'] !== 'related'))
    return requested;
  return {
    id: requested['id'] === rootId ? `group-${rootId}` : rootId,
    kind: 'group',
    match: 'all',
    children: [requested],
  };
}
function propose(
  base: RuleDefinition,
  patch: string,
  creating: boolean,
): { candidate: unknown; sample?: PreviewEdits } {
  const input = readPatch(patch, creating);
  const parts = replaceParts(base, input['replaceNodes']);
  const when = rootCondition(input['when'] ?? parts.when, base.when.id);
  const candidate = {
    ...base,
    name: input['name'] ?? base.name,
    description: input['description'] ?? base.description,
    when: object(when)
      ? { ...when, children: append(when['children'], input['appendConditions']) }
      : when,
    then: append(input['then'] ?? parts.then, input['appendActions']),
  };
  const sample = input['sample'];
  if (sample === undefined) return { candidate };
  return { candidate, sample: readSample(sample) };
}
function readSample(sample: unknown): PreviewEdits {
  const parsed = z
    .record(
      z.string().max(80),
      z.object({
        title: z.string().max(500).optional(),
        description: z.string().max(500).optional(),
        comment: z.string().max(500).optional(),
      }),
    )
    .safeParse(sample);
  if (!parsed.success)
    throw Error('Provide sample text by task ID and title, description or comment.');
  const edits: Record<string, { title?: string; description?: string; comment?: string }> = {};
  for (const [id, value] of Object.entries(parsed.data)) {
    edits[id] = {
      ...(value.title === undefined ? {} : { title: value.title }),
      ...(value.description === undefined ? {} : { description: value.description }),
      ...(value.comment === undefined ? {} : { comment: value.comment }),
    };
  }
  return edits;
}
interface RejectedRule {
  errors: RuleIssue[];
  help: string;
}
interface CheckedRule {
  definition: RuleDefinition;
  preview: {
    matched: RulePreview['evaluation']['matched'];
    firstPassOnly?: true;
    changes: Array<{ field: string; before: unknown; after: unknown }>;
    skipped: RuleIssue[];
  };
}
export class RuleAssistantTurn {
  requestedSave = false;
  repairing = false;
  answer: string | undefined;
  applied: StoredRule | undefined;
  issue: string | undefined;
  get checked(): boolean {
    return this.reviewed_abyssPrivate !== undefined;
  }
  private reviewed_abyssPrivate:
    | { token: string; definition: RuleDefinition; creating: boolean; companions: RuleDefinition[] }
    | undefined;
  private checks = 0;
  readonly base: RuleDefinition;
  constructor(
    private readonly ports_abyssPrivate: RuleAuthoringPorts,
    private readonly attached_abyssPrivate: StoredRule | undefined,
    private readonly signal_abyssPrivate: AbortSignal,
  ) {
    this.base = attached_abyssPrivate?.definition ?? emptyRule(ports_abyssPrivate.id());
  }
  assertCurrent(): void {
    this.signal_abyssPrivate.throwIfAborted();
    if (this.answer !== undefined) throw Error('This turn is complete.');
    this.assertRevision();
  }
  private assertRevision(): void {
    if (this.attached_abyssPrivate === undefined) return;
    const live = this.ports_abyssPrivate.store.state.rules.find(
      (r) => r.definition.id === this.base.id,
    );
    if (live?.revision !== this.attached_abyssPrivate.revision)
      throw Error('The attached rule has changed. Check its current revision.');
  }
  private async inspect(
    base: RuleDefinition,
    patch: string,
    creating: boolean,
  ): Promise<RejectedRule | CheckedRule> {
    const { candidate, sample } = propose(base, patch, creating),
      statuses = this.ports_abyssPrivate.statuses();
    if (!isRuleDefinition(candidate, statuses)) {
      const errors = validateRule(candidate, statuses).slice(0, 6);
      this.issue = errors.map((e) => e.message).join(' ');
      this.repairing = this.requestedSave;
      return {
        errors,
        help: 'Use lookup for a working example of the rejected field or action. Only setStatus accepts target (self or descendants). Other actions act on the matched task.',
      };
    }
    const definition = copyRuleDraft(candidate);
    const example = await this.ports_abyssPrivate.preview(
      definition,
      this.signal_abyssPrivate,
      sample,
    );
    this.assertCurrent();
    if (!example.stable)
      throw Error(
        'The rule did not reach a stable value on the sample. Revise the actions and check it again.',
      );
    this.issue = undefined;
    this.repairing = false;
    const preview = {
      matched: example.evaluation.matched,
      ...(example.firstPassOnly && { firstPassOnly: example.firstPassOnly }),
      changes: example.evaluation.intents.slice(0, 6).map((i) => ({
        field: i.field,
        before: sampleValue(i.before),
        after: sampleValue(i.after),
      })),
      skipped: example.evaluation.skipped.slice(0, 3),
    };
    return { definition, preview };
  }
  private async inspectCompanions(
    patches: string[],
    creating: boolean,
  ): Promise<RuleDefinition[] | RejectedRule> {
    if (patches.length > 0 && !creating) throw Error('Use create=true for multiple new rules.');
    const companions: RuleDefinition[] = [];
    for (const patch of patches) {
      const checked = await this.inspect(emptyRule(this.ports_abyssPrivate.id()), patch, true);
      if ('errors' in checked) return checked;
      companions.push(checked.definition);
    }
    return companions;
  }
  verifySave(): void {
    if (this.applied !== undefined) return;
    this.assertRevision();
    if (this.requestedSave)
      throw Error(this.issue ?? 'The rule was checked but the save did not complete.');
  }
  private async check(
    patch: string,
    create: boolean,
    save?: string,
    alsoCreate: string[] = [],
  ): Promise<unknown> {
    this.assertCurrent();
    this.reviewed_abyssPrivate = undefined;
    if (save !== undefined) this.requestedSave = true;
    const creating = create || this.attached_abyssPrivate === undefined;
    const base =
      create && this.attached_abyssPrivate !== undefined
        ? emptyRule(this.ports_abyssPrivate.id())
        : this.base;
    const checked = await this.inspect(base, patch, creating);
    if ('errors' in checked) return checked;
    const companions = await this.inspectCompanions(alsoCreate, creating);
    if (!Array.isArray(companions)) return companions;
    const token = `checked-${String(++this.checks)}`;
    this.reviewed_abyssPrivate = { token, definition: checked.definition, creating, companions };
    if (save !== undefined) return await this.apply(token, save);
    return {
      token,
      ...checked.preview,
      ...(companions.length > 0 && { alsoChecked: companions.map((c) => c.name) }),
    };
  }
  private async apply(token: string, explanation: string): Promise<unknown> {
    this.assertCurrent();
    this.requestedSave = true;
    const draft = this.reviewed_abyssPrivate;
    if (draft?.token !== token) throw Error('Check the proposed rule in this turn first.');
    this.reviewed_abyssPrivate = undefined;
    const entry =
      draft.creating || this.attached_abyssPrivate === undefined
        ? await this.ports_abyssPrivate.store.addRule(draft.definition, draft.companions)
        : await this.ports_abyssPrivate.store.applyCheckedRule(
            draft.definition,
            this.attached_abyssPrivate.revision,
            this.ports_abyssPrivate.editor,
          );
    this.signal_abyssPrivate.throwIfAborted();
    this.applied = entry;
    this.answer = explanation;
    return { saved: true, enabled: entry.enabled };
  }
  readonly tools = {
    lookup: tool({
      description:
        'Choose an exact name. For attached node details pass id; paginate using next as offset.',
      inputSchema: z.object({
        name: z.enum([
          ...Object.keys(ruleCatalog.fields),
          ...Object.keys(ruleCatalog.actions),
          'attached',
          'dates',
          'relations',
          'statusOptions',
        ]),
        id: z.string().max(128).optional(),
        offset: z.number().int().min(0).max(65536).optional(),
      }),
      execute: ({ name, id, offset }) =>
        name === 'attached'
          ? attachedInfo(this.attached_abyssPrivate?.definition, id, offset)
          : lookup(name, this.ports_abyssPrivate.statuses()),
    }),
    check_rule: tool({
      description:
        'Validate and dry-run a JSON patch. Pass save with a brief description to commit. create=true creates a separate disabled rule. For several requested new rules, put their remaining JSON patches in alsoCreate. All must pass before any is saved. Omit save for preview.',
      inputSchema: z.object({
        patch: z.string().max(24000),
        create: z.boolean().optional(),
        alsoCreate: z.array(z.string().max(24000)).max(7).optional(),
        save: z.string().trim().min(1).max(2000).optional(),
      }),
      execute: async ({ patch, create, save, alsoCreate }) =>
        await this.guarded_abyssPrivate(() => this.check(patch, create === true, save, alsoCreate)),
    }),
    apply_rule: tool({
      description:
        'Save the most recently checked rule and explain its behavior and the sample result.',
      inputSchema: z.object({
        token: z.string().max(40),
        explanation: z.string().trim().min(1).max(2000),
      }),
      execute: async ({ token, explanation }) =>
        await this.guarded_abyssPrivate(() => this.apply(token, explanation)),
    }),
    reply: tool({
      description:
        'Discuss a rule or preview it without saving. Only ask for information needed to proceed.',
      inputSchema: z.object({ text: z.string().trim().min(1).max(24000) }),
      execute: ({ text }) => {
        this.assertCurrent();
        this.answer = text;
        return { answered: true };
      },
    }),
  };
  private async guarded_abyssPrivate(operation: () => Promise<unknown>): Promise<unknown> {
    try {
      return await operation();
    } catch (cause) {
      this.signal_abyssPrivate.throwIfAborted();
      if (cause instanceof SyntaxError) this.issue = 'Use a valid JSON patch.';
      else this.issue = cause instanceof Error ? cause.message : 'The edit failed.';
      return { error: this.issue };
    }
  }
}
