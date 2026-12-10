import { tool } from 'ai';
import * as z from 'zod';
import { PRIORITY_LEVELS } from '../../priority';
import { emptyRule, newRuleAction, newRulePredicate } from '../../rules/ruleDraft';
import type { StoredRule } from '../../rules/ruleFile';
import type { PreviewEdits } from '../../rules/rulePreview';
import {
  ruleCatalog,
  type RuleAction,
  type RuleDefinition,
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
function guidance(name: string, statuses: RuleStatusCatalog): object {
  if (name === 'priority' || name === 'setPriority') return { values: PRIORITY_LEVELS };
  if (name === 'status' || name === 'setStatus') return { values: statuses };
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
      example: newRulePredicate('condition', name, statuses),
    };
  if (known(ruleCatalog.actions, name))
    return {
      ...ruleCatalog.actions[name],
      ...guidance(name, statuses),
      example: newRuleAction('action', name, statuses),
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
function propose(
  base: RuleDefinition,
  patch: string,
  creating: boolean,
): { candidate: unknown; sample?: PreviewEdits } {
  const input = readPatch(patch, creating);
  const parts = replaceParts(base, input['replaceNodes']);
  const when = input['when'] ?? parts.when;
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
export class RuleAssistantTurn {
  answer: string | undefined;
  applied: string | undefined;
  issue: string | undefined;
  get checked(): boolean {
    return this.reviewed_abyssPrivate !== undefined;
  }
  private reviewed_abyssPrivate: { token: string; definition: RuleDefinition } | undefined;
  private checks = 0;
  readonly base: RuleDefinition;
  constructor(
    private readonly ports_abyssPrivate: RuleAuthoringPorts,
    private readonly attached_abyssPrivate: StoredRule | undefined,
    private readonly signal_abyssPrivate: AbortSignal,
  ) {
    this.base = attached_abyssPrivate?.definition ?? emptyRule(ports_abyssPrivate.id());
  }
  private current_abyssPrivate(): void {
    this.signal_abyssPrivate.throwIfAborted();
    if (this.answer !== undefined) throw Error('This turn is complete.');
    if (this.attached_abyssPrivate === undefined) return;
    const live = this.ports_abyssPrivate.store.state.rules.find(
      (r) => r.definition.id === this.base.id,
    );
    if (live?.revision !== this.attached_abyssPrivate.revision)
      throw Error('The attached rule has changed. Check its current revision.');
  }
  private async check(patch: string): Promise<unknown> {
    this.current_abyssPrivate();
    this.reviewed_abyssPrivate = undefined;
    const { candidate, sample } = propose(
        this.base,
        patch,
        this.attached_abyssPrivate === undefined,
      ),
      statuses = this.ports_abyssPrivate.statuses();
    if (!isRuleDefinition(candidate, statuses)) {
      const errors = validateRule(candidate, statuses).slice(0, 6);
      this.issue = errors.map((e) => e.message).join(' ');
      return { errors };
    }
    const example = await this.ports_abyssPrivate.preview(
      candidate,
      this.signal_abyssPrivate,
      sample,
    );
    this.current_abyssPrivate();
    if (!example.stable)
      throw Error('The changes would apply again. Make the rule converge and check it again.');
    this.issue = undefined;
    const token = `checked-${String(++this.checks)}`;
    this.reviewed_abyssPrivate = { token, definition: candidate };
    return {
      token,
      matched: example.evaluation.matched,
      changes: example.evaluation.intents.slice(0, 6).map((i) => ({
        field: i.field,
        before: sampleValue(i.before),
        after: sampleValue(i.after),
      })),
      skipped: example.evaluation.skipped.slice(0, 3),
    };
  }
  private async apply(token: string, explanation: string): Promise<unknown> {
    this.current_abyssPrivate();
    const draft = this.reviewed_abyssPrivate;
    if (draft?.token !== token) return { error: 'Check the proposed rule in this turn first.' };
    this.reviewed_abyssPrivate = undefined;
    const entry =
      this.attached_abyssPrivate === undefined
        ? await this.ports_abyssPrivate.store.addRule(draft.definition)
        : await this.ports_abyssPrivate.store.applyCheckedRule(
            draft.definition,
            this.attached_abyssPrivate.revision,
            this.ports_abyssPrivate.editor,
          );
    this.signal_abyssPrivate.throwIfAborted();
    this.applied = entry.definition.id;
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
        'Preview a JSON patch: name, description, when, then, appendConditions, appendActions, replaceNodes. Optional sample: {task:{title,description,comment}}.',
      inputSchema: z.object({ patch: z.string().max(24000) }),
      execute: async ({ patch }) => await this.guarded_abyssPrivate(() => this.check(patch)),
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
      description: 'Answer a question or request missing details.',
      inputSchema: z.object({ text: z.string().trim().min(1).max(2000) }),
      execute: ({ text }) => {
        this.current_abyssPrivate();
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
