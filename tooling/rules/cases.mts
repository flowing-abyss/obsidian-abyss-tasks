import { ruleExamples } from '../../src/rules/ruleExamples';
import type {
  RuleAction,
  RuleCondition,
  RuleDefinition,
  RuleField,
} from '../../src/rules/ruleSchema';
import { ruleCatalog } from '../../src/rules/ruleSchema';
import { fieldWorldFacts, ruleFieldScenario } from '../../test/support/ruleCoverageFixtures';
import { requireValue } from './host.mts';

const subjectTag = '#matrix-subject';
const marker = '#matrix-hit';
const archiveSeed = '# Native archive\n';
const yes = 'Match.md';
const no = 'Opposite.md';
const dateGlyph = {
  start: '🛫',
  scheduled: '⏳',
  due: '📅',
  created: '➕',
  completion: '✅',
  cancelled: '❌',
};
const priorities = { A: '🔺', B: '⏫', C: '🔼', D: '', E: '🔽', F: '⏬' };
const openStamp = '2026-03-01T10:00:00+07:00';
const baseline = '2024-02-28';
const filesFor = (p: string, n: string) => ({ [yes]: p, [no]: n });
export type MatrixCase = {
  id: string;
  group: string;
  definition: RuleDefinition;
  files: Record<string, string>;
  expected: Record<string, string>;
  markers: { file: string; line: number; token: string }[];
  dynamic: { file: string; kind: 'start' | 'stop' | 'archive'; index?: number; input?: string }[];
  expectedCount: number;
  rationale?: string;
  expectedIssue?: { nodeId: string; message: string };
};
const predicate = (id: string, field: string, op: string, value?: unknown) =>
  ({ kind: 'predicate', id, field, op, ...(value !== undefined && { value }) }) as RuleCondition;
const addMarker: RuleAction = { id: 'effect', kind: 'addTag', value: marker };
const matchSubject = predicate('subject-scope', 'tags', 'has', subjectTag);
function line(title = 'Subject', fields: string[] = [], symbol = ' ', marked = true): string {
  return (
    '- [' +
    symbol +
    '] ' +
    [title, ...(marked ? [subjectTag] : []), ...fields].filter(Boolean).join(' ')
  );
}
const note = (text: string) => text + '\n';
const task = (title = 'Subject', fields: string[] = [], status = ' ', marked = true) =>
  note(line(title, fields, status, marked));
function create(
  id: string,
  group: string,
  scope: string,
  cond: readonly RuleCondition[],
  actions: readonly RuleAction[],
  files: Record<string, string>,
): MatrixCase {
  const contents = {
    ...files,
    'Sentinel.md': '# Unrelated native note\n\n- [ ] Keep sentinel ^matrix-sentinel\n',
    'archive.md': archiveSeed,
  };
  return {
    id,
    group,
    files: contents,
    expected: { ...contents },
    markers: [],
    dynamic: [],
    expectedCount: 1,
    definition: {
      id,
      name: 'Native ' + id,
      when: {
        id: 'matrix-when',
        kind: 'group',
        match: 'all',
        children: [
          predicate('case-scope', 'filePath', 'contains', scope + '/'),
          matchSubject,
          ...cond,
        ],
      },
      then: actions,
    },
  };
}
function subjectLine(body: string) {
  const i = body.split('\n').findIndex((l) => l.includes(subjectTag));
  if (i < 0) throw Error('Missing fixture subject: ' + body);
  return i;
}
function added(
  c: MatrixCase,
  token: string,
  file = yes,
  index = subjectLine(requireValue(c.files[file], file)),
) {
  c.markers.push({ file, line: index, token: ' ' + token });
}
function sub(c: MatrixCase, old: string, newValue: string, file = yes) {
  const original = requireValue(c.expected[file], file);
  if (!original.includes(old)) throw Error('Fixture lacks ' + old + ' in ' + c.id);
  c.expected[file] = original.replace(old, newValue);
}
function advance(day: string, steps: number): string {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + steps);
  return d.toISOString().slice(0, 10);
}
type FactPatch = Partial<import('../../src/rules/ruleFacts').RuleFact>;
function fieldTokens(p: FactPatch) {
  const fields: string[] = [];
  if (p.priority && p.priority !== 'D') fields.push(priorities[p.priority]);
  if (p.onCompletion === 'delete') fields.push('🏁 delete');
  if (p.tags) fields.push(...p.tags);
  for (const [key, glyph] of Object.entries(dateGlyph))
    if (p[key as keyof typeof dateGlyph])
      fields.push(glyph + ' ' + p[key as keyof typeof dateGlyph]);
  if (p.time) fields.push('⏰ ' + p.time);
  if (p.duration !== undefined) fields.push('⏱️ ' + p.duration + 'm');
  if (p.recurrence) fields.push('🔁 ' + (p.recurrence === 'read me' ? 'every day' : 'every week'));
  if (p.dependsOn?.length) fields.push('⛔ ' + p.dependsOn.join(', '));
  return fields;
}
function pathFixture(
  field: string,
  p: FactPatch,
  count: number,
  ctx: { scope: string; today: string },
  positive: boolean,
) {
  let title = p.title ?? 'Subject';
  const fields = fieldTokens(p);
  if (field === 'linkedNote')
    title += positive
      ? ' [paper](' + ctx.scope + '/Research/My%20Paper.md#Methods)'
      : ' [[' + ctx.scope + '/Researchers/My Paper|paper]]';
  let body = task(title, fields, p.status ?? ' ');
  if (p.description) body += '\t- > ' + p.description + '\n';
  for (const comment of p.comments ?? []) body += '\t- 2026-03-01: ' + comment.text + '\n';
  if (p.running) body += '\t- ' + openStamp + ' →\n';
  for (let i = 0; i < count; i++) body += '\t' + task('Child ' + i, [], ' ', false);
  if (p.parentId)
    body =
      task('Outer parent', [], ' ', false) +
      body
        .trimEnd()
        .split('\n')
        .map((l) => '\t' + l)
        .join('\n') +
      '\n';
  return body;
}
function fieldCases(scope: string, today: string) {
  return Object.entries(ruleCatalog.fields).flatMap(([name, operators]) =>
    operators.map((op) => fieldCase(scope, today, name as RuleField, op)),
  );
}
function fieldCase(scope: string, today: string, field: RuleField, op: string) {
  const sc = ruleFieldScenario(field, op);
  const facts = fieldWorldFacts(field, sc);
  const y = { ...sc.yes },
    n = { ...sc.no };
  let yf = yes,
    nf = no,
    v = sc.value;
  if (field === 'filePath') {
    yf = 'read me.md';
    nf = 'skip it.md';
    if (op === 'equals') v = scope + '/' + yf;
  }
  if (field === 'recurrence') {
    const recurrence: Record<string, string> = {
      equals: 'every day',
      contains: 'day',
      regex: 'every d.y',
    };
    v = recurrence[op] ?? v;
  }
  if (field === 'due' && op === 'withinNext') {
    y.due = advance(today, 1);
    n.due = advance(today, 8);
  }
  if (field === 'linkedNote') v = scope + '/Research';
  const yCount = field === 'childCount' ? facts.filter((x) => x.parentId === 'yes').length : 0;
  const nCount = field === 'childCount' ? facts.filter((x) => x.parentId === 'no').length : 0;
  const f: Record<string, string> = {
    [yf]: pathFixture(field, y, yCount, { scope, today }, true),
    [nf]: pathFixture(field, n, nCount, { scope, today }, false),
  };
  if (field === 'blocking') f['Blocker.md'] = task('Active dependency', ['🆔 active'], ' ', false);
  if (field === 'linkedNote') {
    f['Research/My Paper.md'] = '## Methods\n';
    f['Researchers/My Paper.md'] = 'Prefix sibling\n';
  }
  const c = create(
    'field-' + field + '-' + op,
    'field',
    scope,
    [predicate('field-check', field, op, v)],
    [addMarker],
    f,
  );
  added(c, marker, yf);
  return c;
}
type Relation = (typeof ruleCatalog.relations)[number];
type Quantifier = (typeof ruleCatalog.quantifiers)[number];
function relativeStatuses(rel: Relation, quantifier: Quantifier, isMatch: boolean) {
  const good = quantifier === 'none' ? !isMatch : isMatch;
  if (rel === 'parent') return [good];
  if (quantifier === 'all' && !isMatch) return [true, false];
  if (quantifier === 'any' && isMatch) return [false, true];
  return [good, good];
}
function relationCases(scope: string) {
  return ruleCatalog.relations.flatMap((rel) =>
    ruleCatalog.quantifiers.map((quantifier) => relationCase(scope, rel, quantifier)),
  );
}
function relationCase(scope: string, rel: Relation, quantifier: Quantifier) {
  const files: Record<string, string> = {};
  const relatedLine = (value: boolean) =>
    line(value ? 'Qualifies' : 'Does not qualify', [], ' ', false);
  for (const [isMatch, file, id] of [
    [true, yes, 'yes'],
    [false, no, 'no'],
  ] as const) {
    // For any/all, the subject in Opposite.md lacks a qualifying relation; for none it has one.
    const vals = relativeStatuses(rel, quantifier, isMatch);
    if (rel === 'parent' || rel === 'ancestors') {
      let lines = vals.map((val, i) => '\t'.repeat(i) + relatedLine(val));
      lines.push('\t'.repeat(vals.length) + line('Subject'));
      files[file] = note(lines.join('\n'));
    } else if (rel === 'children' || rel === 'descendants') {
      const rows = [
        line('Subject'),
        ...vals.map((val, i) => '\t'.repeat(rel === 'children' ? 1 : i + 1) + relatedLine(val)),
      ];
      files[file] = note(rows.join('\n'));
    } else if (rel === 'blockers') {
      const ids = vals.map((_, i) => id + 'block' + i);
      files[file] = task('Subject', ['⛔ ' + ids.join(', ')]);
      files[id + '-edges.md'] = note(
        vals.map((val, i) => relatedLine(val) + ' 🆔 ' + ids[i]).join('\n'),
      );
    } else {
      const dep = id + 'source';
      files[file] = task('Subject', ['🆔 ' + dep]);
      files[id + '-edges.md'] = note(vals.map((val) => relatedLine(val) + ' ⛔ ' + dep).join('\n'));
    }
  }
  const c = create(
    'relation-' + rel + '-' + quantifier,
    'relation',
    scope,
    [
      {
        id: 'bound-related',
        kind: 'related',
        relation: rel,
        quantifier,
        where: predicate('relative-title', 'title', 'equals', 'Qualifies'),
      },
    ],
    [addMarker],
    files,
  );
  added(c, marker);
  return c;
}
type TargetDate = (typeof ruleCatalog.actions.setDate.fields)[number];
type DateMode = (typeof ruleCatalog.writeModes)[number];
type Source = (typeof ruleCatalog.dateSources)[number];
type DayField = (typeof ruleCatalog.dates)[number];
function oppositeDate(mode: DateMode, target: TargetDate, expectedDay: string) {
  if (mode === 'set') return expectedDay;
  return target === 'start' ? '2024-01-01' : '2030-01-01';
}
function dateSource(kind: Source, field: DayField | undefined, offset: number) {
  if (kind === 'fixed') return { source: kind, day: baseline, offset };
  if (kind === 'task' || kind === 'parent')
    return { source: kind, field: requireValue(field, 'source date'), offset };
  return { source: kind, offset };
}
function dateCases(scope: string, today: string) {
  return ruleCatalog.actions.setDate.fields.flatMap((target) =>
    ruleCatalog.writeModes.flatMap((mode) =>
      ruleCatalog.dateSources.flatMap((kind) => {
        const fields = kind === 'task' || kind === 'parent' ? ruleCatalog.dates : [undefined];
        return fields.map((field) => dateCase(scope, today, target, mode, kind, field));
      }),
    ),
  );
}
function dateNotes(
  target: TargetDate,
  mode: DateMode,
  kind: Source,
  from: DayField | undefined,
  dates: { same: boolean; oldToken: string; sourceToken: string; expectedDay: string },
) {
  const { same, oldToken, sourceToken, expectedDay } = dates;
  const dest: string[] = [];
  if (mode === 'set' && same) dest.push(oldToken);
  if (kind === 'task' && !same && from) dest.push(sourceToken);
  if (kind === 'latestBlockerDue') dest.push('⛔ latest');
  let positive = task('Subject', dest);
  if (kind === 'parent')
    positive = task('Source parent', [sourceToken], ' ', false) + '\t' + positive;
  // The opposite is prepared with an occupied destination for fill and the correct date for set.
  // Same-source set uses the observed original date as a one-shot guard so replay cannot drift.
  const negFields = dest.filter((t) => !t.startsWith(dateGlyph[target] + ' '));
  negFields.push(dateGlyph[target] + ' ' + oppositeDate(mode, target, expectedDay));
  let negative = task('Control', negFields);
  if (kind === 'parent')
    negative = task('Source parent', [sourceToken], ' ', false) + '\t' + negative;
  const files: Record<string, string> = filesFor(positive, negative);
  if (kind === 'latestBlockerDue')
    files['Dependency.md'] = task('Latest', ['🆔 latest', '📅 ' + baseline], ' ', false);
  return files;
}
function dateCase(
  scope: string,
  today: string,
  target: TargetDate,
  mode: DateMode,
  kind: Source,
  from: DayField | undefined,
) {
  const same = kind === 'task' && target === from;
  const offset = kind === 'task' && from === 'due' && target === 'start' ? -1 : 1;
  const expectedDay = advance(kind === 'today' ? today : baseline, offset);
  const oldToken = dateGlyph[target] + ' ' + baseline;
  const sourceToken = from ? dateGlyph[from] + ' ' + baseline : '';
  const files = dateNotes(target, mode, kind, from, { same, oldToken, sourceToken, expectedDay });
  const conditions: RuleCondition[] = [];
  if (same && mode === 'set')
    conditions.push(predicate('one-shot-origin', target, 'on', { source: 'fixed', day: baseline }));
  const dateRef = dateSource(kind, from, offset);
  const c = create(
    'date-' + target + '-' + mode + '-' + kind + (from ? '-' + from : ''),
    'date',
    scope,
    conditions,
    [{ id: 'date', kind: 'setDate', field: target, mode, source: dateRef }],
    files,
  );
  if (same && mode === 'fill') {
    c.expectedCount = 0;
    c.rationale = 'An empty destination cannot simultaneously supply its own date.';
    c.expectedIssue = {
      nodeId: 'date',
      message: `Add a ${target} date to the task or choose another date source.`,
    };
  } else {
    if (same) sub(c, ' ' + oldToken, '');
    added(c, dateGlyph[target] + ' ' + expectedDay);
  }
  return c;
}
function actionCases(scope: string, today: string) {
  return Object.entries(ruleCatalog.actions).flatMap(([kind, schema]) =>
    schema.fields.map((field) => actionCase(scope, today, kind as RuleAction['kind'], field)),
  );
}
function dynamicAction(c: MatrixCase, kind: RuleAction['kind'], positive: string) {
  if (kind === 'startTimer') c.dynamic.push({ file: yes, kind: 'start', index: 0 });
  if (kind === 'stopTimer') c.dynamic.push({ file: yes, kind: 'stop', index: 1 });
  if (kind === 'archive') {
    const block = positive.split('\n').slice(2).join('\n');
    c.expected[yes] = '# Source\n\n';
    c.dynamic.push({ file: 'archive.md', kind: 'archive', input: block });
  }
}
function actionCase(scope: string, today: string, kind: RuleAction['kind'], field: string) {
  let positive = task(),
    negative = task('Subject', [], 'x');
  let condition = predicate('condition', 'status', 'equals', ' ');
  let action: RuleAction;
  const id = 'action';
  let addedValue = '',
    old = '',
    replacement = '';
  const clearValues: Record<string, string> = {
    priority: '⏫',
    start: '🛫 ' + baseline,
    scheduled: '⏳ ' + baseline,
    due: '📅 ' + baseline,
    time: '⏰ 13:01',
    duration: '⏱️ 30m',
  };
  switch (kind) {
    case 'setPriority':
      action = { id, kind, value: 'B' };
      addedValue = '⏫';
      break;
    case 'setTime':
      action = { id, kind, value: '10:00' };
      addedValue = '⏰ 10:00';
      break;
    case 'setDuration':
      action = { id, kind, value: 15 };
      addedValue = '⏱️ 15m';
      break;
    case 'clear':
      action = { id, kind, field: field as Extract<RuleAction, { kind: 'clear' }>['field'] };
      if (field === 'description') {
        positive += '\t- > owned\n';
        negative += '\t- > owned\n';
        old = '\t- > owned\n';
      } else {
        positive = task('Subject', [requireValue(clearValues[field], field)]);
        negative = task('Subject', [requireValue(clearValues[field], field)], 'x');
        old = ' ' + clearValues[field];
      }
      break;
    case 'setDate':
      action = { id, kind, field: field as TargetDate, mode: 'set', source: { source: 'today' } };
      addedValue = requireValue(dateGlyph[field as keyof typeof dateGlyph], field) + ' ' + today;
      break;
    case 'addTag':
      action = { id, kind, value: '#work' };
      addedValue = '#work';
      break;
    case 'removeTag':
      action = { id, kind, value: '#work' };
      positive = task('Subject', ['#WORK']);
      negative = task('Subject', ['#WORK'], 'x');
      old = ' #WORK';
      break;
    case 'copyParentTags':
      action = { id, kind };
      positive = task('Parent', ['#parent'], ' ', false) + '\t' + positive;
      negative = task('Parent', ['#parent'], ' ', false) + '\t' + negative;
      addedValue = '#parent';
      break;
    case 'setStatus':
      action = { id, kind, target: 'self', value: '?' };
      old = '- [ ]';
      replacement = '- [?]';
      break;
    case 'setText':
      action = { id, kind, field: field as 'title' | 'description', value: 'fixed' };
      if (field === 'title') {
        old = 'Subject';
        replacement = 'fixed';
      } else {
        positive += '\t- > owned\n';
        negative += '\t- > owned\n';
        old = '> owned';
        replacement = '> fixed';
      }
      break;
    case 'replace':
      condition = predicate('condition', field, 'contains', 'fixme');
      action = { id, kind, conditionId: 'condition', value: 'fixed' };
      old = 'fixme';
      replacement = 'fixed';
      if (field === 'title') {
        positive = task('before fixme after');
        negative = task('before unchanged after');
      } else {
        const pref = field === 'description' ? '\t- > ' : '\t- 2026-03-01: ';
        positive += pref + 'before fixme after\n';
        negative += pref + 'before unchanged after\n';
      }
      break;
    case 'startTimer':
      action = { id, kind };
      break;
    case 'stopTimer':
      action = { id, kind };
      positive += '\t- ' + openStamp + ' →\n';
      break;
    case 'archive':
      action = { id, kind };
      condition = predicate('condition', 'status', 'equals', 'x');
      positive = '# Source\n\n' + task('Archive target', [], 'x');
      negative = task('Keep active');
  }
  const c = create(
    'action-' + kind + '-' + field,
    'action',
    scope,
    [condition],
    [action],
    filesFor(positive, negative),
  );
  if (addedValue) added(c, addedValue);
  if (old) sub(c, old, replacement);
  dynamicAction(c, kind, positive);
  return c;
}
function examples(scope: string, today: string) {
  return ruleExamples.map((rule, i) => {
    const number = i + 1;
    const c = create(
      'example-' + number,
      'example',
      scope,
      structuredClone(rule.when.children),
      structuredClone(rule.then),
      filesFor(task(), task(' Opposite')),
    );
    const inputs = (positive: string, negative: string, extra: Record<string, string> = {}) => {
      Object.assign(c.files, filesFor(positive, negative), extra);
      Object.assign(c.expected, filesFor(positive, negative), extra);
    };
    if (number === 1) {
      inputs(task('прочитать главу', ['#Old']), task('написать главу', ['#Old']));
      added(c, '#category/reading');
    } else if (number === 2) {
      inputs(task('Work', ['#Context/Work']), task('Work', ['#Context/Work', '📅 ' + baseline]));
      added(c, '📅 ' + advance(today, 3));
    } else if (number === 3) {
      inputs(task('Track', [], '/'), task('Other'));
      c.dynamic.push({ file: yes, kind: 'start', index: 0 });
      added(c, '🛫 ' + today);
    } else if (number === 4) {
      inputs(task('Wait', [], '?') + '\t- ' + openStamp + ' →\n', task('Other'));
      c.dynamic.push({ file: yes, kind: 'stop', index: 1 });
      added(c, '⏳ ' + advance(today, 3));
    } else if (number === 5) {
      inputs(
        task('Release', [], 'x') +
          '\t' +
          task('Check', [], ' ', false) +
          '\t\t' +
          task('Proof', [], ' ', false),
        task('Active parent') + '\t' + task('Child', [], ' ', false),
      );
      sub(c, '[ ] Check', '[x] Check');
      sub(c, '[ ] Proof', '[x] Proof');
      added(c, '✅ ' + today, yes, 1);
      added(c, '✅ ' + today, yes, 2);
      c.expectedCount = 2;
    } else if (number === 6) {
      inputs(task('Soon', ['📅 ' + advance(today, 1)]), task('Later', ['📅 ' + advance(today, 8)]));
      added(c, '⏫');
      added(c, '#urgent');
    } else if (number === 7) {
      inputs(task('Ready', ['⛔ solved']), task('Waiting', ['⛔ active']), {
        'Blockers.md':
          task('Finished', ['🆔 solved'], 'x', false) + task('Active', ['🆔 active'], ' ', false),
      });
      added(c, '#type/next');
      added(c, '⏳ ' + today);
    } else if (number === 8) {
      // Scope the Research root to the transaction's folder while retaining the actual underFolder predicate.
      const children = c.definition.when.children.map((node) =>
        node.kind === 'predicate' && node.field === 'linkedNote'
          ? { ...node, value: scope + '/Research/' }
          : node,
      );
      c.definition = { ...c.definition, when: { ...c.definition.when, children } };
      inputs(
        task('Read [[' + scope + '/Research/Paper]]'),
        task('Read [[' + scope + '/Researchers/Paper]]'),
        { 'Research/Paper.md': 'Inside\n', 'Researchers/Paper.md': 'Outside\n' },
      );
      added(c, '#category/research');
    } else if (number === 9) {
      inputs(
        task('Parent', ['#work', '#design'], ' ', false) + '\t' + task('Child', ['#Work']),
        task('Root', ['#Work']),
      );
      added(c, '#design');
    } else if (number === 10) {
      inputs(
        task('Review') + '\t' + task('Done', [], 'x', false),
        task('Not ready') + '\t' + task('Active', [], ' ', false),
      );
      sub(c, '[ ] Review', '[r] Review');
    } else if (number === 11) {
      inputs(task('before TODO: proof after'), task('before unchanged after'));
      sub(c, 'TODO: proof', 'Done: proof');
    } else if (number === 12) {
      inputs(
        task('Overdue', ['⏳ ' + advance(today, -1)]),
        task('Future', ['⏳ ' + advance(today, 1)]),
      );
      sub(c, '⏳ ' + advance(today, -1), '⏳ ' + today);
    } else if (number === 13) {
      const block = task('Archive me', ['#archive'], 'x');
      inputs('# Source\n\n' + block, task('Keep active', ['#archive']));
      c.expected[yes] = '# Source\n\n';
      c.dynamic.push({ file: 'archive.md', kind: 'archive', input: block });
    } else if (number === 14) {
      inputs(task('Dependent', ['⛔ early, later, closed']), task('Clear'), {
        'Early.md': task('Early', ['🆔 early', '📅 ' + baseline], ' ', false),
        'Later.md': task('Later', ['🆔 later', '📅 2024-03-03'], '/', false),
        'Closed.md': task('Closed', ['🆔 closed', '📅 2024-03-28'], 'x', false),
      });
      added(c, '🛫 2024-03-04');
    }
    return c;
  });
}
export function generateCases(scope: string, today: string) {
  return [
    ...fieldCases(scope, today),
    ...relationCases(scope),
    ...dateCases(scope, today),
    ...actionCases(scope, today),
    ...examples(scope, today),
  ];
}
