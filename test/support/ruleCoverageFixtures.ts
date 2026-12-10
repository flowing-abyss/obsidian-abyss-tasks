import { type RuleFact, type RuleField } from '../../src/rules';
import { fact } from './ruleFixtures';

type FieldKind = 'text' | 'enum' | 'tags' | 'date' | 'number' | 'time' | 'link';
interface FieldFixture {
  kind: FieldKind;
  yes: unknown;
  no: unknown;
  readonly yesPatch: Partial<RuleFact>;
  readonly noPatch: Partial<RuleFact>;
}
function pair(kind: FieldKind, field: keyof RuleFact, yes: unknown, no: unknown): FieldFixture {
  return { kind, yes, no, yesPatch: { [field]: yes }, noPatch: { [field]: no } };
}
function text(field: 'title' | 'description' | 'recurrence' | 'filePath'): FieldFixture {
  return pair('text', field, 'read me', 'skip it');
}
function date(
  field: 'start' | 'scheduled' | 'due' | 'created' | 'completion' | 'cancelled',
): FieldFixture {
  return pair('date', field, '2026-03-02', '2026-03-09');
}
const yesComments = [{ id: 'one', text: 'read me' }],
  noComments = [{ id: 'two', text: 'skip it' }];
export const ruleFieldFixtures: Record<RuleField, FieldFixture> = {
  title: text('title'),
  description: text('description'),
  filePath: text('filePath'),
  recurrence: text('recurrence'),
  comment: {
    kind: 'text',
    yes: 'read me',
    no: 'skip it',
    yesPatch: { comments: yesComments },
    noPatch: { comments: noComments },
  },
  status: pair('enum', 'status', '?', '/'),
  category: {
    kind: 'enum',
    yes: 'done',
    no: 'in-progress',
    yesPatch: { status: 'x' },
    noPatch: { status: '/' },
  },
  priority: pair('enum', 'priority', 'B', 'D'),
  onCompletion: pair('enum', 'onCompletion', 'delete', 'keep'),
  tags: {
    kind: 'tags',
    yes: '#Work/Research',
    no: '#Work/Researchers',
    yesPatch: { tags: ['#Work/Research'] },
    noPatch: { tags: ['#Work/Researchers'] },
  },
  start: date('start'),
  scheduled: date('scheduled'),
  due: date('due'),
  created: date('created'),
  completion: date('completion'),
  cancelled: date('cancelled'),
  time: pair('time', 'time', '10:00', '12:00'),
  duration: pair('number', 'duration', 10, 12),
  childCount: { kind: 'number', yes: 1, no: 3, yesPatch: {}, noPatch: {} },
  commentCount: {
    kind: 'number',
    yes: 1,
    no: 3,
    yesPatch: { comments: yesComments },
    noPatch: { comments: [...yesComments, ...noComments, { id: 'three', text: 'third' }] },
  },
  kind: { kind: 'enum', yes: 'subtask', no: 'root', yesPatch: { parentId: 'p' }, noPatch: {} },
  blocking: {
    kind: 'enum',
    yes: 'blocked',
    no: 'clear',
    yesPatch: { dependsOn: ['active'] },
    noPatch: {},
  },
  linkedNote: {
    kind: 'link',
    yes: 'Research/',
    no: 'Researchers/',
    yesPatch: { linkedNotes: ['Research/P.md'] },
    noPatch: { linkedNotes: ['Researchers/P.md'] },
  },
  running: pair('enum', 'running', true, false),
};
interface Scenario {
  value?: unknown;
  yes: Partial<RuleFact>;
  no: Partial<RuleFact>;
  reverse?: boolean;
}
function orderedValue(f: FieldFixture, op: string): unknown {
  if (op === 'equals') return f.yes;
  if (f.kind === 'time') return '11:00';
  return Number(f.yes) + 1;
}
function emptyPatch(field: RuleField): Partial<RuleFact> {
  if (field === 'comment') return { comments: [] };
  if (field === 'title' || field === 'filePath') return { [field]: '' };
  return {};
}
function dateValue(op: string): unknown {
  if (op === 'withinNext') return 2;
  const day = op === 'on' ? '2026-03-02' : '2026-03-05';
  return { source: 'fixed', day };
}
function comparison(f: FieldFixture, op: string): unknown {
  if (op === 'equals' || op === 'notEquals') return f.yes;
  if (op === 'greater' || op === 'less') return orderedValue(f, op);
  if (['on', 'after', 'before', 'withinNext'].includes(op)) return dateValue(op);
  const literals: Record<string, string> = {
    contains: 'read',
    regex: 'r[a-z]+ me',
    has: '#work/research',
    lacks: '#work/research',
    subtree: '#work/research',
    underFolder: 'Research',
  };
  const literal = literals[op];
  if (literal === undefined) throw new Error(`Missing ordinary comparison fixture: ${op}`);
  return literal;
}
export function ruleFieldScenario(field: RuleField, op: string): Scenario {
  const f = ruleFieldFixtures[field];
  if (op === 'present') return { yes: f.yesPatch, no: emptyPatch(field) };
  if (op === 'empty') return { yes: emptyPatch(field), no: f.yesPatch };
  if (op === 'subtree')
    return { yes: { tags: ['#WORK/research/paper'] }, no: f.noPatch, value: '#work/research' };
  const reverse = ['notEquals', 'greater', 'after', 'lacks'].includes(op);
  return {
    yes: reverse ? f.noPatch : f.yesPatch,
    no: reverse ? f.yesPatch : f.noPatch,
    value: comparison(f, op),
    reverse,
  };
}
export function fieldWorldFacts(field: RuleField, scenario: Scenario): RuleFact[] {
  const nodes = [
    fact('yes', scenario.yes),
    fact('no', scenario.no),
    fact('p'),
    fact('blocker', { dependencyId: 'active' }),
  ];
  if (field === 'childCount') {
    const parents =
      scenario.reverse === true ? ['no', 'yes', 'yes', 'yes'] : ['yes', 'no', 'no', 'no'];
    parents.forEach((parentId, i) => nodes.push(fact(`child-${i}`, { parentId })));
  }
  return nodes;
}
