import { wrapLanguageModel } from 'ai';
import { RuleChatSession } from '../../src/ai/rules/RuleChatSession';
import { readRuleFile, type StoredRule } from '../../src/rules/ruleFile';
import { previewRule } from '../../src/rules/rulePreview';
import type { RuleCondition } from '../../src/rules/ruleSchema';
import { RulesRuntime, type RuleRunIssue } from '../../src/rules/RulesRuntime';
import { RuleStorageConflict, RulesStore } from '../../src/rules/RuleStore';
import { createRuleTaskWriter } from '../../src/rules/RuleTaskWriter';
import { validateRule } from '../../src/rules/ruleValidation';
import { runRuleWork } from '../../src/rules/ruleWork';
import { StatusCatalog } from '../../src/tasks/domain/StatusCatalog';
import { equal } from '../command-live/taskStateOracle';
import { publicApiHarness } from '../support/publicApiHarness';
import { seed, statuses, type IntentTurn, type RuleIntentCase, type TaskEffects } from './cases';

const today = '2026-12-10';
const sentinel = { ...seed, id: 'unattached', name: 'Unrelated synthetic rule' };
function storage(initial: string | null = null) {
  let bytes = initial;
  const store = new RulesStore(
    {
      read: async () => bytes,
      write: async (expected, next) => {
        if (expected !== bytes) throw new RuleStorageConflict('Stale fixture write.');
        bytes = next;
      },
    },
    (r) => validateRule(r, statuses),
  );
  return {
    store,
    bytes: () => bytes,
    entries: () => readRuleFile(bytes).rules.filter((r) => r.definition.id !== sentinel.id),
  };
}

async function digest(text: string | null): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text ?? ''));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function* conditions(node: RuleCondition): Generator<RuleCondition> {
  yield node;
  if (node.kind === 'group') {
    for (const child of node.children) yield* conditions(child);
  } else if (node.kind === 'related' && node.where !== undefined) yield* conditions(node.where);
}
function matchesIssues(
  issues: readonly RuleRunIssue[],
  entries: readonly StoredRule[],
  expected: TaskEffects['expectedIssue'],
): boolean {
  if (expected === undefined) return issues.length === 0;
  const [entry] = entries;
  if (entries.length !== 1 || entry === undefined) return false;
  const nodes = [...conditions(entry.definition.when)].filter(expected.condition);
  const [node] = nodes;
  return (
    nodes.length === 1 &&
    node !== undefined &&
    equal(issues, [
      {
        ruleId: entry.definition.id,
        nodeId: node.id,
        revision: entry.revision,
        message: expected.message,
      },
    ])
  );
}
async function taskEffects(serialized: string | null, fixture: TaskEffects) {
  const subject = 'Examples.md',
    control = 'Elsewhere.md',
    untouched = '# Control\n- [ ] Unrelated #keep\n';
  const statusCatalog = new StatusCatalog(
    statuses.map((s) => ({
      ...s,
      id: s.name,
      defaultForType: 'defaultForType' in s && s.defaultForType === true,
    })),
  );
  const h = await publicApiHarness(
    { [subject]: fixture.before, [control]: untouched },
    { index: { statusCatalog } },
  );
  h.clock(Date.UTC(2026, 11, 10, 12));
  const persisted = storage(serialized);
  let ready = false;
  const runtime = new RulesRuntime({
    ...h.index.ruleSources(),
    store: persisted.store,
    write: createRuleTaskWriter(h.service),
    settled: (path) => h.reads.coverage({ path }).type === 'ok',
    ready: () => ready,
    complete: () => h.reads.coverage().type === 'ok',
    resolve: () => undefined,
    statuses: () => statuses,
    today: () => today,
    yield: async () => {},
    compute: async (mode, input) => runRuleWork(mode, input),
    id: () => crypto.randomUUID(),
    report: () => {},
  });
  const sub = h.reads.subscribe((event) => {
    if (event.type === 'accepted') runtime.accepted(event.change);
    else if (event.type === 'health')
      runtime.sourceHealth(event.change.filePath, event.change.phase);
  });
  try {
    h.reads.activateOccurrences();
    await persisted.store.load();
    for (const entry of persisted.entries())
      await persisted.store.setEnabled(entry.definition.id, entry.revision, true);
    ready = true;
    const first = await runtime.runAll();
    await runtime.idle();
    const firstEntries = persisted.entries();
    const counts = firstEntries.map((entry) => entry.runCount).sort((a, b) => a - b);
    const bytes = await h.read(subject),
      after = persisted.bytes();
    const replay = await runtime.runAll();
    await runtime.idle();
    const issues: string[] = [];
    if (!matchesIssues(first.issues, firstEntries, fixture.expectedIssue))
      issues.push('first-run-issues');
    if (!matchesIssues(replay.issues, persisted.entries(), fixture.expectedIssue))
      issues.push('replay-issues');
    if (bytes !== fixture.after) issues.push('task-markdown');
    if (!equal(counts, fixture.counts)) issues.push('confirmed-run-counts');
    const controlAfter = await h.read(control),
      replayBytes = await h.read(subject);
    if (controlAfter !== untouched) issues.push('unrelated-note');
    if (replay.changed !== 0 || bytes !== replayBytes || after !== persisted.bytes())
      issues.push('second-run-changed');
    return {
      issues,
      counts,
      runIssues: { first: first.issues, replay: replay.issues },
      replayChanges: replay.changed,
      noteSha256: await digest(bytes),
      expectedSha256: await digest(fixture.after),
      replaySha256: await digest(replayBytes),
      controlSha256: await digest(controlAfter),
    };
  } finally {
    sub.unsubscribe();
    runtime.dispose();
    persisted.store.dispose();
    h.dispose();
  }
}

async function handEdit(store: RulesStore, entry: StoredRule) {
  return await store.editRule(
    {
      ...entry.definition,
      description: 'Kept from the manual editor',
      when: {
        ...entry.definition.when,
        match: 'all',
        children: [
          { id: 'manual-queue', kind: 'predicate', field: 'tags', op: 'has', value: '#queue' },
        ],
      },
      then: [...entry.definition.then, { id: 'manual-tag', kind: 'addTag', value: '#manual' }],
    },
    entry.revision,
    Symbol('manual editor'),
  );
}

function retained(before: StoredRule | undefined, after: StoredRule | undefined): boolean {
  if (before === undefined || after === undefined || after.revision <= before.revision)
    return false;
  const old = before.definition,
    updated = after.definition;
  return (
    equal({ ...old, then: undefined }, { ...updated, then: undefined }) &&
    updated.then.length === old.then.length + 1 &&
    equal(updated.then.slice(0, -1), old.then)
  );
}

type Model = Parameters<typeof wrapLanguageModel>[0]['model'];
interface Generation {
  tools: string[];
  reason: string;
}
export interface IntentResult {
  outcome: IntentTurn['outcome'];
  failures: string[];
  generations: Generation[];
  ruleFileBeforeSha256: string;
  ruleFileAfterSha256: string;
  revisions: number[];
  effects?: Awaited<ReturnType<typeof taskEffects>>;
}
type Storage = ReturnType<typeof storage>;
type Baseline = { bytes: string | null; entry: StoredRule | undefined };
function checkedReply(turn: IntentTurn, chat: RuleChatSession): string[] {
  if (turn.outcome === 'stale')
    return chat.state.error !== undefined && chat.state.draft === turn.prompt
      ? []
      : ['stale-turn-accepted'];
  return chat.state.error === undefined && chat.state.messages.slice(-1)[0]?.role === 'assistant'
    ? []
    : ['turn-did-not-finish'];
}
function storedChanges(turn: IntentTurn, state: Storage, before: Baseline): string[] {
  const after = state.entries(),
    failures: string[] = [];
  if (after.length !== turn.count) failures.push('saved-rule-count');
  if (turn.name !== undefined && !after.some(({ definition }) => definition.name === turn.name))
    failures.push('requested-name');
  if (after.some((entry) => entry.enabled || entry.runCount !== 0)) failures.push('rule-activated');
  const unrelated = readRuleFile(state.bytes()).rules.find((r) => r.definition.id === sentinel.id);
  if (!equal({ definition: sentinel, enabled: false, revision: 1, runCount: 0 }, unrelated))
    failures.push('unrelated-rule');
  if (turn.outcome === 'append' && !retained(before.entry, after[0]))
    failures.push('attached-edit-lost');
  return failures;
}
async function checkTurn(
  turn: IntentTurn,
  state: Storage,
  before: Baseline,
  chat: RuleChatSession,
) {
  const failures = [...checkedReply(turn, chat), ...storedChanges(turn, state, before)];
  if (turn.outcome === 'discussion' || turn.outcome === 'stale') {
    if (before.bytes !== state.bytes()) failures.push('unexpected-rule-write');
  }
  const effects =
    turn.effects !== undefined && failures.length === 0
      ? await taskEffects(state.bytes(), turn.effects)
      : undefined;
  if (effects !== undefined) failures.push(...effects.issues);
  return {
    failures,
    ruleFileBeforeSha256: await digest(before.bytes),
    ruleFileAfterSha256: await digest(state.bytes()),
    revisions: state.entries().map((entry) => entry.revision),
    ...(effects !== undefined && { effects }),
  };
}

export async function runIntentCase(
  scenario: RuleIntentCase,
  model: Model,
): Promise<IntentResult[]> {
  const state = storage();
  await state.store.load();
  await state.store.addRule(sentinel);
  if (scenario.seed !== undefined) await state.store.addRule(scenario.seed);
  let pendingEdit: (() => Promise<void>) | undefined;
  let generations: Generation[] = [];
  const observed = wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      wrapGenerate: async ({ doGenerate }) => {
        const edit = pendingEdit;
        pendingEdit = undefined;
        const response = doGenerate();
        await edit?.();
        const result = await response;
        generations.push({
          tools: result.content.flatMap((p) =>
            p.type === 'tool-call' &&
            ['lookup', 'check_rule', 'apply_rule', 'reply'].includes(p.toolName)
              ? [p.toolName]
              : [],
          ),
          reason: result.finishReason.unified,
        });
        return result;
      },
    },
  });
  let nextRule = 0;
  const chat = new RuleChatSession(
    {
      store: state.store,
      model: () => observed,
      available: () => true,
      statuses: () => statuses,
      id: () => `fixture-rule-${++nextRule}`,
      preview: (rule, signal, edits) =>
        previewRule(
          rule,
          {
            today,
            statuses,
            compute: async (mode, input) => runRuleWork(mode, input),
          },
          signal,
          edits,
        ),
    },
    () => {},
  );
  if (scenario.seed !== undefined) chat.attach(scenario.seed.id);
  const results: IntentResult[] = [];
  try {
    for (const turn of scenario.turns) {
      generations = [];
      const current = () => ({ bytes: state.bytes(), entry: state.entries()[0] });
      let before = current();
      const edit = async () => {
        const entry = state.entries()[0];
        if (entry === undefined) throw Error('Missing fixture attachment.');
        await handEdit(state.store, entry);
        before = current();
      };
      if (turn.manual === 'before') await edit();
      if (turn.manual === 'during') pendingEdit = edit;
      await chat.send(turn.prompt);
      const receipt = await checkTurn(turn, state, before, chat);
      if (pendingEdit !== undefined) receipt.failures.push('in-flight-edit-unreached');
      if (generations.length === 0) receipt.failures.push('no-model-result');
      results.push({ outcome: turn.outcome, generations, ...receipt });
      if (receipt.failures.length !== 0) break;
    }
  } finally {
    chat.dispose();
    state.store.dispose();
  }
  return results;
}
