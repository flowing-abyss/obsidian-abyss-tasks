// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { migrateSettings } from '../src/settings/migration';
import {
  admitsTaskNode,
  type TaskMembershipContext,
  type TaskMembershipValue,
} from '../src/task-lists/taskNodeMembership';
import { isTaskInboxMember, localDate, matchesInboxPolicy } from '../src/tasks';

const today = localDate('2026-01-01');
const tomorrow = localDate('2026-01-02');

function value(overrides: Partial<TaskMembershipValue> = {}): TaskMembershipValue {
  return {
    depth: 0,
    tags: [],
    planning: {},
    status: 'open',
    statusSymbol: ' ',
    source: { filePath: 'tasks.md', line: 1 },
    ...overrides,
  };
}

function context(excludeDatedTasks?: boolean): TaskMembershipContext {
  const settings = structuredClone(DEFAULT_SETTINGS);
  if (excludeDatedTasks !== undefined) settings.inbox.excludeDatedTasks = excludeDatedTasks;
  return {
    selection: 'inbox',
    settings,
    today,
    observedTags: [],
  };
}

describe('inbox excludeDatedTasks', () => {
  it('defaults to false so existing Inbox behavior is unchanged', () => {
    expect(DEFAULT_SETTINGS.inbox.excludeDatedTasks).toBe(false);
  });

  it.each(['due', 'scheduled', 'start'] as const)(
    'keeps tasks with %s out of the inbox only when enabled',
    (field) => {
      const dated = value({ planning: { [field]: tomorrow } });
      expect(admitsTaskNode(dated, context(false))).toBe(true);
      expect(admitsTaskNode(dated, context(true))).toBe(false);
      expect(
        isTaskInboxMember({
          mode: 'untagged',
          hasInboxTag: false,
          tagCount: 0,
          depth: 0,
          hasPlanningDate: true,
          excludeDatedTasks: true,
        }),
      ).toBe(false);
    },
  );

  it('still admits undated tasks when enabled in untagged, tag, and both modes', () => {
    for (const mode of ['untagged', 'tag', 'both'] as const) {
      const ctx = context(true);
      ctx.settings.inbox.mode = mode;
      ctx.settings.inbox.tag = '#inbox';
      const tags = mode === 'untagged' ? [] : ['#inbox'];
      expect(admitsTaskNode(value({ tags }), ctx)).toBe(true);
    }
  });

  it('excludes dated tasks in tag and both modes as well', () => {
    for (const mode of ['tag', 'both'] as const) {
      const ctx = context(true);
      ctx.settings.inbox.mode = mode;
      ctx.settings.inbox.tag = '#inbox';
      expect(
        admitsTaskNode(value({ tags: ['#inbox'], planning: { due: tomorrow } }), ctx),
      ).toBe(false);
    }
  });

  it('filters dated tasks consistently in matchesInboxPolicy for both membership expectations', () => {
    const policy = {
      mode: 'tag' as const,
      serviceTag: '#inbox',
      member: true,
      excludeDatedTasks: true,
    };
    expect(matchesInboxPolicy(['#inbox'], 0, policy, false)).toBe(true);
    expect(matchesInboxPolicy(['#inbox'], 0, policy, true)).toBe(false);
    expect(matchesInboxPolicy(['#inbox'], 0, { ...policy, member: false }, true)).toBe(true);
  });

  it('treats missing excludeDatedTasks as disabled without rewriting legacy settings', () => {
    const legacy: Record<string, unknown> = {
      inbox: { mode: 'tag', tag: '#inbox', removeTagOnAssign: true },
    };
    migrateSettings(legacy);
    expect(legacy['inbox']).toEqual({
      mode: 'tag',
      tag: '#inbox',
      removeTagOnAssign: true,
    });
    const box = legacy['inbox'] as { excludeDatedTasks?: boolean };
    expect(
      isTaskInboxMember({
        mode: 'tag',
        hasInboxTag: true,
        tagCount: 1,
        depth: 0,
        hasPlanningDate: true,
        ...(box.excludeDatedTasks === undefined
          ? {}
          : { excludeDatedTasks: box.excludeDatedTasks }),
      }),
    ).toBe(true);

    const enabled: Record<string, unknown> = {
      inbox: {
        mode: 'tag',
        tag: '#inbox',
        removeTagOnAssign: true,
        excludeDatedTasks: true,
      },
    };
    migrateSettings(enabled);
    expect((enabled['inbox'] as Record<string, unknown>)['excludeDatedTasks']).toBe(true);
  });
});
