import { describe, expect, it } from 'vitest';
import { evaluateRule } from '../src/rules/ruleEvaluation';
import { createRuleWorld, type RuleFact } from '../src/rules/ruleFacts';
import { exampleRuleStatuses } from '../src/rules/ruleSchema';
import { validateRule } from '../src/rules/ruleValidation';
import { runRulesPerformance } from '../tooling/performance/rules/native';
import {
  buildWorkload,
  checkAudit,
  expectedFixes,
  repetitions,
  scenarios,
  summarizeSamples,
} from '../tooling/performance/rules/workload';
import { expectDefined } from './helpers';

const scope = '__abyss_rules_native_qa__/case';
describe('native Rules performance workload', () => {
  it('uses the real evaluator on the fixture and keeps an identical title outside the scope untouched', () => {
    const fixture = buildWorkload(scope);
    expect(validateRule(fixture.bulk, exampleRuleStatuses)).toEqual([]);
    expect(validateRule(fixture.scoped, exampleRuleStatuses)).toEqual([]);
    const facts: RuleFact[] = Object.entries(fixture.files).flatMap(([filePath, body]) =>
      body
        .trimEnd()
        .split('\n')
        .map((line, n) => ({
          id: `${filePath}:${n}`,
          filePath,
          line: n,
          title: line.slice(6),
          comments: [],
          status: ' ',
          priority: 'D',
          onCompletion: 'keep',
          tags: [],
          dependsOn: [],
          linkedNotes: [],
          running: false,
        })),
    );
    expect(facts).toHaveLength(fixture.roots);
    const outside = {
      ...expectDefined(facts[0]),
      title: 'Review batch 01',
      id: 'outside',
      filePath: 'Other.md',
    };
    const world = createRuleWorld([...facts, outside], '2026-12-10', exampleRuleStatuses);
    expect(
      [...world.facts.values()].filter(
        (f) => evaluateRule(fixture.bulk, world, f.id).intents.length > 0,
      ),
    ).toHaveLength(2);
    expect(evaluateRule(fixture.bulk, world, 'outside').intents).toEqual([]);
  });

  it('rejects full scans for a simple edit, foreground bulk work and duplicate writes on replay', () => {
    const fixture = buildWorkload(scope);
    const target = JSON.stringify([fixture.target, 0, []]);
    const local = {
      outcomes: [{ target, field: 'tags', state: 'changed' }],
      modified: [`${scope}/focus.md`, `${scope}/focus.md`],
      maxSubjects: 1,
      totalSubjects: 2,
      workerPasses: 0,
      passes: 2,
      writes: 1,
      changed: 1,
    };
    expect(() => {
      checkAudit('scoped-edit', local, fixture);
    }).not.toThrow();
    const stale = { target, field: 'tags', state: 'stale' };
    const retry = { ...local, writes: 2, outcomes: [stale, ...local.outcomes] };
    expect(() => {
      checkAudit('scoped-edit', retry, fixture);
    }).not.toThrow();
    expect(() => {
      checkAudit(
        'scoped-edit',
        { ...retry, modified: [...retry.modified, `${scope}/focus.md`] },
        fixture,
      );
    }).toThrow();
    expect(() => {
      checkAudit('scoped-edit', { ...retry, outcomes: [...local.outcomes, stale] }, fixture);
    }).toThrow();
    expect(() => {
      checkAudit('scoped-edit', { ...local, maxSubjects: 12 }, fixture);
    }).toThrow();
    expect(() => {
      checkAudit('bulk-repair', { ...local, maxSubjects: 12, changed: 2, writes: 2 }, fixture);
    }).toThrow();
    expect(() => {
      checkAudit(
        'bulk-replay',
        { ...local, maxSubjects: 12, workerPasses: 1, changed: 0 },
        fixture,
      );
    }).toThrow();
  });

  it('refuses another vault before reading or writing any host state', async () => {
    const host = { vault: { getName: () => 'Production' } } as unknown as Parameters<
      typeof runRulesPerformance
    >[0];
    await expect(runRulesPerformance(host, scope, () => {})).rejects.toThrow(
      'unexpected transaction scope',
    );
  });

  it('requires 20 distinct measured iterations of each workload for a report', () => {
    const samples = scenarios.flatMap((scenario) =>
      Array.from({ length: repetitions }, (_, iteration) => ({
        scenario,
        iteration,
        durationMs: iteration + 1,
        maxFrameGapMs: 16,
        longTasks: 0,
        longTaskMs: 0,
        domNodes: 1,
        facts: { confirmed: expectedFixes(scenario) },
      })),
    );
    expect(summarizeSamples(samples)['scoped-edit']?.durationMs).toMatchObject({
      n: 20,
      median: 10.5,
      p95: 19,
    });
    expect(() => summarizeSamples(samples.slice(1))).toThrow('Incomplete Rules workload');
    samples[1] = expectDefined(samples[0]);
    expect(() => summarizeSamples(samples)).toThrow('Incomplete confirmed observations');
  });
});
