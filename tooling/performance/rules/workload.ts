import type { RuleDefinition, RulePredicate } from '../../../src/rules/ruleSchema';
import { summarize } from '../statistics';
import type { Distribution, Sample } from '../types';

export const scenarios = [
  'idle',
  'disabled-edit',
  'scoped-edit',
  'bulk-repair',
  'bulk-replay',
] as const;
export type Scenario = (typeof scenarios)[number];
export const repetitions = 20;
export interface Audit {
  outcomes: Array<{ target: string; field: string; state: string }>;
  modified: string[];
  maxSubjects: number;
  totalSubjects: number;
  passes: number;
  workerPasses: number;
  writes: number;
  changed: number;
}

export interface Workload {
  target: string;
  bulkFiles: string[];
  files: Record<string, string>;
  scoped: RuleDefinition;
  bulk: RuleDefinition;
  roots: number;
}
export function buildWorkload(scope: string): Workload {
  const target = `${scope}/focus.md`;
  const bulkFiles = [`${scope}/batch-one.md`, `${scope}/batch-two.md`];
  const files: Record<string, string> = { [target]: '- [ ] Focus' };
  bulkFiles.forEach((path, i) => {
    files[path] = `- [ ] Review batch 0${String(i + 1)}`;
  });
  for (let file = 0; file < 24; file++) {
    files[`${scope}/background-${String(file)}.md`] = Array.from(
      { length: 32 },
      (_, i) => `- [ ] Review monthly papers for section ${String(file * 32 + i)}`,
    ).join('\n');
  }
  function rule(
    id: string,
    match: RulePredicate,
    title: RulePredicate,
    tag: string,
  ): RuleDefinition {
    return {
      id,
      name: id,
      when: { id: 'all', kind: 'group', match: 'all', children: [match, title] },
      then: [{ id: 'tag', kind: 'addTag', value: tag }],
    };
  }
  const scoped = rule(
    'profile-local',
    { id: 'path', kind: 'predicate', field: 'filePath', op: 'equals', value: target },
    { id: 'title', kind: 'predicate', field: 'title', op: 'equals', value: 'Focus selected' },
    '#profile-hit',
  );
  const bulk = rule(
    'profile-regex',
    { id: 'path', kind: 'predicate', field: 'filePath', op: 'contains', value: `${scope}/` },
    {
      id: 'title',
      kind: 'predicate',
      field: 'title',
      op: 'regex',
      value: '^Review batch [0-9]{2}$',
    },
    '#profile-bulk',
  );
  return { target, files, bulkFiles, scoped, bulk, roots: 3 + 24 * 32 };
}

function repairPaths(scenario: Scenario, fixture: Workload): string[] {
  if (scenario === 'bulk-repair') return fixture.bulkFiles;
  if (scenario === 'scoped-edit') return [fixture.target];
  return [];
}

/** Each scoped edit includes one user command and each confirmed repair one separate Markdown write. */
export function checkModifications(
  scenario: Scenario,
  modified: readonly string[],
  fixture: Workload,
): void {
  const expected = [...repairPaths(scenario, fixture)];
  if (scenario === 'scoped-edit' || scenario === 'disabled-edit') expected.push(fixture.target);
  const ordered = (paths: readonly string[]): string =>
    JSON.stringify([...paths].sort((a, b) => a.localeCompare(b)));
  if (ordered(modified) !== ordered(expected))
    throw Error(`Unexpected Markdown writes for ${scenario}: ${JSON.stringify(modified)}`);
}

function successfulAttempts(scenario: Scenario, counts: Audit, fixture: Workload): boolean {
  const pending = new Map(
    repairPaths(scenario, fixture).map((p) => [JSON.stringify([p, 0, []]), 0]),
  );
  for (const result of counts.outcomes) {
    const attempts = pending.get(result.target);
    if (attempts === undefined || result.field !== 'tags') return false;
    if (result.state === 'changed') pending.delete(result.target);
    else if (result.state === 'stale' && attempts < 2) pending.set(result.target, attempts + 1);
    else return false;
  }
  return pending.size === 0;
}
export function checkAudit(scenario: Scenario, counts: Audit, fixture: Workload): void {
  const expected = expectedFixes(scenario);
  function plannedScope(): boolean {
    if (scenario === 'scoped-edit') return counts.maxSubjects === 1 && counts.workerPasses === 0;
    if (scenario === 'bulk-repair' || scenario === 'bulk-replay')
      return (
        counts.maxSubjects === fixture.roots &&
        counts.workerPasses === counts.passes &&
        counts.passes > 0
      );
    return counts.passes === 0 && counts.totalSubjects === 0;
  }
  checkModifications(scenario, counts.modified, fixture);
  if (
    !successfulAttempts(scenario, counts, fixture) ||
    counts.changed !== expected ||
    !plannedScope()
  ) {
    throw Error(`Unexpected native work for ${scenario}: ${JSON.stringify(counts)}`);
  }
}
export function expectedFixes(scenario: Scenario): number {
  if (scenario === 'scoped-edit') return 1;
  if (scenario === 'bulk-repair') return 2;
  return 0;
}

type Metric = 'durationMs' | 'longTasks' | 'longTaskMs' | 'maxFrameGapMs';
type Summary = Record<string, Record<Metric, Distribution>>;
export function summarizeSamples(samples: readonly Sample[]): Summary {
  if (samples.length !== scenarios.length * repetitions) throw Error('Incomplete Rules workload');
  return Object.fromEntries(
    scenarios.map((name) => {
      const rows = samples.filter((s) => s.scenario === name);
      if (
        rows.length !== repetitions ||
        rows.some((s, i) => s.iteration !== i || s.facts['confirmed'] !== expectedFixes(name))
      ) {
        throw Error(`Incomplete confirmed observations for ${name}`);
      }
      function distribution(field: Metric): Distribution {
        return summarize(
          rows.map((s) => {
            const value = s[field];
            if (value === null) throw Error(`Missing native observations for ${field}`);
            return value;
          }),
        );
      }
      return [
        name,
        {
          durationMs: distribution('durationMs'),
          maxFrameGapMs: distribution('maxFrameGapMs'),
          longTasks: distribution('longTasks'),
          longTaskMs: distribution('longTaskMs'),
        },
      ];
    }),
  );
}
