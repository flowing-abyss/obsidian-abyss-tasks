// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseRun, renderReport } from '../tooling/performance/report';
import { compareRuns, summarize } from '../tooling/performance/statistics';
import {
  completedWorkProblem,
  fixtureScenarioProblem,
  scenarioIds,
  type ProfileRun,
} from '../tooling/performance/types';

function run(values: number[], overrides: Partial<ProfileRun> = {}): ProfileRun {
  return {
    schemaVersion: 1,
    id: 'test',
    createdAt: '2026-10-16T00:00:00Z',
    status: 'complete',
    restored: true,
    identity: { fixture: 'same', viewport: '1280x800' },
    build: { commit: 'abc', dirty: false, sha256: 'exact' },
    expectedScenarios: ['startup'],
    samples: values.map((durationMs, iteration) => ({
      scenario: 'startup',
      iteration,
      durationMs,
      longTasks: 0,
      longTaskMs: 0,
      maxFrameGapMs: 0,
      domNodes: 10,
      facts: { roots: 4000 },
    })),
    diagnostics: [],
    errors: [],
    ...overrides,
  };
}

describe('native performance statistics', () => {
  it.each(['notes.search.continuation.first', 'notes.search.over-ceiling'])(
    'requires exact actual prefix-call facts for %s',
    (scenario) => {
      const sample = run([10]).samples[0];
      if (sample === undefined) throw new Error('Missing sample');
      const facts = scenario.endsWith('first')
        ? {
            characters: 25,
            bytes: 25,
            sources: 1,
            results: 1,
            complete: false,
            coverage: 'complete',
          }
        : {
            characters: 4194305,
            bytes: 4194307,
            code: 'RESOURCE_LIMIT',
            certifiedComplete: false,
            readable: true,
          };
      expect(
        completedWorkProblem({
          ...sample,
          scenario,
          facts: { ...facts, pages: 3, emptyPrefixPages: 2 },
        }),
      ).toBeUndefined();
      for (const invalid of [
        { pages: 3 },
        { pages: 3, emptyPrefixPages: 0 },
        { pages: 0, emptyPrefixPages: -1 },
      ]) {
        expect(
          completedWorkProblem({ ...sample, scenario, facts: { ...facts, ...invalid } }),
        ).toContain('Invalid completed work');
      }
    },
  );
  it('rejects missing command work facts and mismatched selection identities', () => {
    const sample = run([10]).samples[0];
    if (sample === undefined) throw new Error('Missing sample');
    const roster = scenarioIds('single-note', false, false, 'stress');
    const stress = run([10], {
      identity: { fixtureKind: 'single-note', startupOnly: false, commandProfile: 'stress' },
      expectedScenarios: roster,
      samples: roster.map((scenario) => ({
        ...sample,
        scenario,
        facts: {
          roots: 4000,
          nodes: 6000,
          writes: 1,
          retainedRoots: 3999,
          lineShift: scenario.endsWith('line-shift') ? 1 : 0,
          exactBytes: true,
        },
      })),
    });
    expect(parseRun(JSON.stringify(stress))).toEqual(stress);
    const invalid = {
      ...stress,
      samples: stress.samples.map((sample) => ({ ...sample, facts: {} })),
    };
    expect(() => parseRun(JSON.stringify(invalid))).toThrow('completed work');
    expect(compareRuns(invalid, invalid).compatible).toBe(false);
    expect(
      fixtureScenarioProblem({
        ...stress,
        identity: { ...stress.identity, commandProfile: 'feature' },
      }),
    ).toBeDefined();
    expect(
      fixtureScenarioProblem({ ...stress, identity: { ...stress.identity, apiOnly: true } }),
    ).toBeDefined();
  });
  it('reports distribution without pretending low-count p95 is stable', () => {
    expect(summarize([100, 1, 4, 2, 3])).toEqual({
      n: 5,
      median: 3,
      p95: 100,
      mad: 1,
      min: 1,
      max: 100,
      lowSampleCount: true,
    });
    expect(() => summarize([])).toThrow();
    expect(() => summarize([NaN])).toThrow();
    expect(() => summarize([-1])).toThrow();
  });
  it('separates material changes, equivalence and uncertain samples', () => {
    const before = run(Array<number>(20).fill(100));
    expect(compareRuns(before, run(Array<number>(20).fill(140))).scenarios[0]?.verdict).toBe(
      'regression',
    );
    expect(compareRuns(before, run(Array<number>(20).fill(60))).scenarios[0]?.verdict).toBe(
      'improvement',
    );
    expect(compareRuns(before, run(Array<number>(20).fill(102))).scenarios[0]?.verdict).toBe(
      'no-material-difference',
    );
    expect(compareRuns(before, run([100, 100])).scenarios[0]?.verdict).toBe('inconclusive');
    const noisy = run(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 10 : 250)));
    expect(compareRuns(before, noisy).scenarios[0]?.verdict).toBe('inconclusive');
    expect(compareRuns(before, noisy)).toEqual(compareRuns(before, noisy));
  });
  it('rejects incompatible, failed, missing and logically different work', () => {
    const before = run(Array<number>(20).fill(100));
    for (const candidate of [
      run([100], { identity: { ...before.identity, fixture: 'changed' } }),
      run([100], { identity: { ...before.identity, fixtureKind: 'wide-tree' } }),
      run([100], { status: 'failed' }),
      run([100], { restored: false }),
      run([100], { expectedScenarios: ['startup', 'search'] }),
      run([100], { samples: [] }),
      run([100], { errors: ['runtime failed'] }),
    ])
      expect(compareRuns(before, candidate).compatible).toBe(false);
    const changed = run(Array<number>(20).fill(90));
    const first = changed.samples[0];
    if (first === undefined) throw new Error('Missing sample');
    first.facts = { roots: 3999 };
    expect(compareRuns(before, changed).compatible).toBe(false);
  });
  it('rejects canonical runs whose fixture kind and scenario roster disagree at parse and compare', () => {
    const roster = scenarioIds('wide-tree', false);
    const canonical = run([100], {
      identity: { fixture: 'wide-digest', fixtureKind: 'wide-tree', startupOnly: false },
      expectedScenarios: roster,
      samples: roster.map((scenario) => ({
        scenario,
        iteration: 0,
        durationMs: 100,
        longTasks: 0,
        longTaskMs: 0,
        maxFrameGapMs: 0,
        domNodes: 10,
        facts: {},
      })),
    });
    expect(parseRun(JSON.stringify(canonical))).toEqual(canonical);
    for (const invalid of [
      { ...canonical, identity: { ...canonical.identity, fixtureKind: 'unknown' } },
      { ...canonical, identity: { ...canonical.identity, fixtureKind: 'standard' } },
      {
        ...canonical,
        expectedScenarios: roster.filter((id) => id !== 'index.metadata-only'),
        samples: canonical.samples.filter((sample) => sample.scenario !== 'index.metadata-only'),
      },
    ]) {
      expect(() => parseRun(JSON.stringify(invalid))).toThrow('fixture scenario');
      expect(compareRuns(invalid, invalid).compatible).toBe(false);
    }
    const startup = {
      ...canonical,
      identity: { ...canonical.identity, startupOnly: true },
      expectedScenarios: ['startup.index'],
      samples: canonical.samples.filter((sample) => sample.scenario === 'startup.index'),
    };
    expect(parseRun(JSON.stringify(startup))).toEqual(startup);
    expect(compareRuns(canonical, startup).compatible).toBe(false);
    const current = { ...startup, identity: { ...startup.identity, enableSpan: true } };
    expect(() => parseRun(JSON.stringify(current))).toThrow('fixture scenario');
    const withEnable = {
      ...current,
      expectedScenarios: ['startup.enable', 'startup.index'],
      samples: startup.samples.flatMap((sample) => [
        { ...sample, scenario: 'startup.enable' },
        sample,
      ]),
    };
    expect(parseRun(JSON.stringify(withEnable))).toEqual(withEnable);
    expect(compareRuns(startup, withEnable).compatible).toBe(false);
  });
  it('rejects different edit-to-query backend and completed-work facts through existing comparison validation', () => {
    const baseline = run(Array<number>(10).fill(100), {
      expectedScenarios: ['search.edit-to-query'],
    });
    for (const sample of baseline.samples) {
      sample.scenario = 'search.edit-to-query';
      sample.facts = {
        backend: 'worker',
        results: 1,
        hydrated: 1,
        exactTitle: true,
        matchingGeneration: true,
      };
    }
    expect(compareRuns(baseline, baseline).compatible).toBe(true);
    for (const change of [
      { backend: 'inline' },
      { results: 2 },
      { hydrated: 0 },
      { exactTitle: false },
      { matchingGeneration: false },
    ]) {
      const candidate = structuredClone(baseline);
      const sample = candidate.samples[0];
      if (sample === undefined) throw new Error('Missing sample');
      Object.assign(sample.facts, change);
      const comparison = compareRuns(baseline, candidate);
      expect(comparison.compatible).toBe(false);
      expect(comparison.scenarios).toEqual([]);
      expect(comparison.reasons).toContain('Different completed work: search.edit-to-query');
    }
  });
  it.each(['standard', 'wide-tree'] as const)(
    'requires each Timeline scenario exactly once in a valid full %s run',
    (kind) => {
      const roster = scenarioIds(kind, false);
      const required = [
        'ui.tasks.timeline',
        'ui.tasks.timeline-scroll',
        'ui.projects.timeline-scroll',
      ];
      for (const id of required) {
        expect(roster.filter((scenario) => scenario === id)).toEqual([id]);
      }
      const complete = run([100], {
        identity: { fixtureKind: kind, startupOnly: false },
        expectedScenarios: roster,
        samples: roster.map((scenario) => ({
          scenario,
          iteration: 0,
          durationMs: 100,
          longTasks: 0,
          longTaskMs: 0,
          maxFrameGapMs: 0,
          domNodes: 10,
          facts: {},
        })),
      });
      expect(parseRun(JSON.stringify(complete))).toEqual(complete);
      expect(compareRuns(complete, complete).compatible).toBe(true);
      for (const id of required) {
        const missing = {
          ...complete,
          samples: complete.samples.filter((sample) => sample.scenario !== id),
        };
        expect(compareRuns(complete, missing).compatible).toBe(false);
        const omitted = {
          ...missing,
          expectedScenarios: roster.filter((scenario) => scenario !== id),
        };
        expect(() => parseRun(JSON.stringify(omitted))).toThrow('fixture scenario');
        expect(compareRuns(complete, omitted).compatible).toBe(false);
      }
      expect(scenarioIds(kind, true)).toEqual(['startup.enable', 'startup.index']);
    },
  );
  it('validates saved results and escapes report labels', () => {
    const saved = run([12, 15], { id: 'test|<script>' });
    expect(parseRun(JSON.stringify(saved))).toEqual(saved);
    expect(() => parseRun('{"schemaVersion":99}')).toThrow();
    expect(() => parseRun(JSON.stringify({ ...saved, samples: [{ durationMs: null }] }))).toThrow();
    expect(renderReport(saved)).toContain('12');
    expect(renderReport(saved)).not.toContain('<script>');
  });
  it('refuses duplicate and incomplete iterations instead of inflating confidence', () => {
    const baseline = run([100, 100]);
    const duplicate = run([100, 100]);
    duplicate.samples = [...duplicate.samples, ...duplicate.samples];
    expect(compareRuns(baseline, duplicate).compatible).toBe(false);
    const missing = run([100, 100], { expectedScenarios: ['startup', 'search'] });
    const first = missing.samples[0];
    if (first === undefined) throw new Error('Missing fixture sample');
    missing.samples.push({ ...first, scenario: 'search' });
    expect(compareRuns(missing, missing).compatible).toBe(false);
  });
});

describe('API profile selection identity', () => {
  it('accepts historical ordinary rosters and validates API selection', () => {
    const normal = {
      identity: { fixtureKind: 'standard', startupOnly: false },
      expectedScenarios: scenarioIds('standard', false),
    };
    expect(fixtureScenarioProblem(normal)).toBeUndefined();
    expect(
      fixtureScenarioProblem({ ...normal, identity: { ...normal.identity, apiOnly: false } }),
    ).toBeUndefined();
    const api = {
      ...normal,
      identity: { ...normal.identity, apiOnly: true },
      expectedScenarios: ['startup.index', 'api.scan', 'api.status'],
    };
    expect(fixtureScenarioProblem(api)).toBeUndefined();
    expect(
      fixtureScenarioProblem({ ...api, expectedScenarios: normal.expectedScenarios }),
    ).toBeDefined();
    expect(
      fixtureScenarioProblem({ ...normal, expectedScenarios: api.expectedScenarios }),
    ).toBeDefined();
    expect(
      fixtureScenarioProblem({ ...api, identity: { ...api.identity, apiOnly: 'true' } }),
    ).toBeDefined();
    expect(
      fixtureScenarioProblem({ ...api, identity: { ...api.identity, startupOnly: true } }),
    ).toBeDefined();
  });
});
