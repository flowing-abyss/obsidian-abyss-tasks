import { expect, it } from 'vitest';
import { generateCases } from '../tooling/rules/cases.mts';
import { verifyCoverage } from '../tooling/rules/coverage.mts';
import { matchesCaseIssues } from '../tooling/rules/matrix.mts';
import { retiringOwner } from '../tooling/rules/retire.mts';
import { outsideControl } from '../tooling/rules/scope-control.mts';
import { matchingWindow } from '../tooling/rules/window.mts';
import { expectDefined } from './helpers';

const scope = '__qa__/case';
const cases = generateCases(scope, '2026-12-10');
it.each(['start', 'scheduled', 'due'])(
  'expects no warning for a same-date %s fill and checks real diagnostics at their owning action',
  (target) => {
    const c = expectDefined(cases.find((c) => c.id === `date-${target}-fill-task-${target}`));
    const issue = {
      ruleId: c.id,
      nodeId: 'date',
      revision: 7,
      message: 'The date offset is outside the supported range.',
    };
    expect(matchesCaseIssues(c, 7, [])).toBe(true);
    expect(matchesCaseIssues(c, 7, [issue])).toBe(false);
    const invalid = { ...c, expectedIssue: { nodeId: issue.nodeId, message: issue.message } };
    expect(matchesCaseIssues(invalid, 7, [issue])).toBe(true);
    expect(matchesCaseIssues(invalid, 8, [issue])).toBe(false);
    expect(matchesCaseIssues(invalid, 7, [{ ...issue, nodeId: 'matrix-when' }])).toBe(false);
    expect(matchesCaseIssues(invalid, 7, [{ ...issue, ruleId: 'another-rule' }])).toBe(false);
    expect(
      matchesCaseIssues(invalid, 7, [{ ...issue, message: 'A different date is missing.' }]),
    ).toBe(false);
    expect(matchesCaseIssues(invalid, 7, [])).toBe(false);
    expect(matchesCaseIssues(invalid, 7, [issue, issue])).toBe(false);
    const set = expectDefined(cases.find((c) => c.id === `date-${target}-set-task-${target}`));
    expect(matchesCaseIssues(set, 7, [])).toBe(true);
    expect(matchesCaseIssues(set, 7, [{ ...issue, ruleId: set.id }])).toBe(false);
  },
);
it('audits all advertised combinations and the fourteen original recipes from the exercised AST', () => {
  const audit = verifyCoverage(cases);
  expect(audit.verified).toBe(235);
  expect(Object.fromEntries(Object.entries(audit.groups).map(([k, v]) => [k, v.verified]))).toEqual(
    { field: 88, relation: 18, action: 25, date: 90, example: 14 },
  );
  const first = expectDefined(cases[0]);
  expect(() => verifyCoverage(cases.slice(1))).toThrow('Missing');
  expect(() => verifyCoverage([...cases, first])).toThrow('Duplicate');
  const wrong = {
    ...first,
    definition: { ...first.definition, when: { ...first.definition.when, children: [] } },
  };
  expect(() => verifyCoverage([wrong, ...cases.slice(1)])).toThrow('Missing field assertion');
  expect(() => verifyCoverage([{ ...first, id: 'field-mislabeled' }, ...cases.slice(1)])).toThrow(
    'Mislabeled',
  );
});
it('retains the positive Markdown and tags outside the scope without duplicating live dependency identities', () => {
  const reading = expectDefined(cases.find((c) => c.id === 'example-1'));
  const copy = outsideControl(reading, { namespace: '__qa__' });
  expect(copy.scope).not.toContain(`${scope}/`);
  expect(copy.scenario.files['Match.md']).toBe(reading.files['Match.md']);
  const blocked = expectDefined(cases.find((c) => c.id === 'example-14'));
  const external = outsideControl(blocked, { namespace: '__qa__' });
  expect(external.scenario.files['Match.md']).toContain(
    '#matrix-subject ⛔ qaout14-early, qaout14-later, qaout14-closed',
  );
  expect(external.scenario.files['Later.md']).toContain('🆔 qaout14-later 📅 2024-03-03');
  expect(blocked.files['Later.md']).toContain('🆔 later 📅 2024-03-03');
});

it('waits for the retired native wave and its store writer before allowing disk restoration', async () => {
  const events: string[] = [];
  let release: () => void = () => undefined;
  const tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  const instance = {
    rulesRuntime: {
      idle: async () => {
        events.push('idle');
      },
    },
    rulesStore: {
      state: { ready: true, saved: true },
      counterWriter: () => async (counts: ReadonlyMap<string, number>) => {
        expect(counts.size).toBe(0);
        events.push('store');
        await tail;
      },
    },
  };
  let current: typeof instance | undefined = instance;
  const drain = await retiringOwner(() => current);
  await expect(drain()).rejects.toThrow('still installed');
  current = undefined;
  let done = false;
  const pending = drain().then(() => {
    done = true;
  });
  await Promise.resolve();
  expect(events).toEqual(['idle', 'idle', 'store']);
  expect(done).toBe(false);
  release();
  await pending;
  expect(done).toBe(true);
});

it('compares the dedicated original geometry and focus including offscreen normal bounds', () => {
  const box = { x: 1709, y: 1075, width: 1710, height: 1072 };
  const prior = {
    bounds: box,
    normal: box,
    maximized: false,
    focused: false,
    visible: true,
    theme: '',
    viewport: [1710, 1072],
  };
  expect(matchingWindow(prior, structuredClone(prior))).toBe(true);
  expect(matchingWindow(prior, { ...prior, bounds: { ...box, x: 0 } })).toBe(false);
  expect(matchingWindow(prior, { ...prior, normal: { ...box, height: 1073 } })).toBe(false);
  expect(matchingWindow(prior, { ...prior, focused: true })).toBe(false);
  expect(matchingWindow(prior, { ...prior, maximized: true })).toBe(false);
});
