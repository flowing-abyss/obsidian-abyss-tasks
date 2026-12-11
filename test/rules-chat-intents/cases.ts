import {
  exampleRuleStatuses,
  type RuleCondition,
  type RuleDefinition,
} from '../../src/rules/ruleSchema';

export const statuses = [
  ...exampleRuleStatuses,
  { symbol: 'v', name: 'Verified', type: 'done' },
  { symbol: '~', name: 'Withdrawn', type: 'cancelled' },
] as const;

export interface TaskEffects {
  before: string;
  after: string;
  counts: number[];
  expectedIssue?: { message: string; condition: (node: RuleCondition) => boolean };
}
export interface IntentTurn {
  prompt: string;
  outcome: 'create' | 'append' | 'discussion' | 'stale';
  count: number;
  name?: string;
  manual?: 'before' | 'during';
  effects?: TaskEffects;
}
export interface RuleIntentCase {
  id: string;
  seed?: RuleDefinition;
  turns: IntentTurn[];
}
const tags = '- [ ] New #intake #keep\n- [ ] Queued #queue\n- [ ] Nested #intake/later\n';
const queued = {
  before: tags,
  after:
    '- [ ] New #intake #keep\n- [ ] Queued #queue #review #manual ⏫\n- [ ] Nested #intake/later\n',
  counts: [1],
};
const family =
  '- [v] Approved\n  - [ ] Child\n    - [/] Grandchild\n- [~] Withdrawn\n  - [ ] Cancel me\n- [/] Active\n  - [ ] Keep me\n';
const blocked =
  '- [ ] First 🆔 first 📅 2026-03-08\n- [/] Later 🆔 later 📅 2026-03-10\n- [x] Finished 🆔 old 📅 2026-04-20\n- [ ] Waiting ⛔ first,later,old 📅 2026-02-01\n- [ ] Unresolved ⛔ missing 📅 2026-01-03\n- [ ] Independent\n';
const timer = '- [r] Review me\n- [/] Keep working\n- [ ] Not started\n';
export const seed: RuleDefinition = {
  id: 'existing',
  name: 'Intake review',
  when: {
    id: 'root',
    kind: 'group',
    match: 'all',
    children: [{ id: 'intake', kind: 'predicate', field: 'tags', op: 'has', value: '#intake' }],
  },
  then: [{ id: 'review', kind: 'addTag', value: '#review' }],
};
export const intentCases: RuleIntentCase[] = [
  {
    id: 'tags-and-manual-edit',
    turns: [
      {
        prompt:
          'Create a rule named Intake review. If a task has the exact tag intake, add review to its tags.',
        outcome: 'create',
        count: 1,
        name: 'Intake review',
        effects: {
          before: tags,
          after: tags.replace('#intake #keep', '#intake #keep #review'),
          counts: [1],
        },
      },
      {
        prompt: 'Ещё добавь высокий приоритет в это правило. Сохрани остальные условия и действия.',
        outcome: 'append',
        count: 1,
        manual: 'before',
        effects: queued,
      },
      {
        prompt:
          'Explain what the edited rule does to a queued task. Just explain, leave the rule as it is.',
        outcome: 'discussion',
        count: 1,
      },
    ],
  },
  {
    id: 'paired-status-types',
    turns: [
      {
        prompt:
          'Создай два отдельных правила. Если тип статуса родителя «выполнено», переводи всех его потомков в стандартный выполненный статус. Если тип статуса родителя «отменено», переводи всех его потомков в стандартный отменённый статус. Это должно работать и с пользовательскими статусами родителя.',
        outcome: 'create',
        count: 2,
        effects: {
          before: family,
          after: family
            .replace('[ ] Child', '[x] Child ✅ 2026-12-10')
            .replace('[/] Grandchild', '[x] Grandchild ✅ 2026-12-10')
            .replace('[ ] Cancel me', '[-] Cancel me ❌ 2026-12-10'),
          counts: [1, 2],
        },
      },
    ],
  },
  {
    id: 'blocker-due',
    turns: [
      {
        prompt:
          'Create a rule for a task with unfinished blockers. Set its due date to one day after the latest due date among its unfinished blockers, even if the task already has a due date.',
        outcome: 'create',
        count: 1,
        effects: {
          before: blocked,
          after: blocked.replace('📅 2026-02-01', '📅 2026-03-11'),
          counts: [1],
          expectedIssue: {
            message:
              'A blocker ID matches no task. Correct the dependency or give its blocker the missing ID.',
            condition: (node) =>
              (node.kind === 'predicate' &&
                node.field === 'blocking' &&
                node.value !== 'unresolved') ||
              (node.kind === 'related' && node.relation === 'blockers'),
          },
        },
      },
    ],
  },
  {
    id: 'exact-status-timer',
    turns: [
      {
        prompt:
          'Создай правило, которое запускает таймер задачи с конкретным пользовательским статусом Review. Другие статусы типа «в процессе» пропусти.',
        outcome: 'create',
        count: 1,
        effects: {
          before: timer,
          after: timer.replace('[r] Review me', '[r] Review me\n\t- 2026-12-10T12:00:00+00:00 →'),
          counts: [1],
        },
      },
    ],
  },
  {
    id: 'stale-attachment',
    seed,
    turns: [
      {
        prompt: 'Add high priority to the attached rule.',
        outcome: 'stale',
        count: 1,
        manual: 'during',
      },
      {
        prompt: 'Теперь добавь высокий приоритет к последней версии этого правила.',
        outcome: 'append',
        count: 1,
        effects: queued,
      },
    ],
  },
  {
    id: 'advice',
    turns: [
      {
        prompt:
          'Можно ли отбирать задачи с тегом #review или одним из пользовательских статусов? Только объясни варианты. Ничего не создавай и не сохраняй.',
        outcome: 'discussion',
        count: 0,
      },
    ],
  },
];
