import { describe, expect, it } from 'vitest';
import {
  groupTasksByDate,
  groupTasksByPriority,
  groupTasksByTag,
  sortTasksByField,
} from '../src/views/taskGrouping';
import { task, useRealMoment } from './helpers';

useRealMoment();

describe('sortTasksByField', () => {
  it('date asc: nearest first (no date sorts last)', () => {
    const t1 = task({ planning: { due: '2026-07-01' } });
    const t2 = task({ planning: { due: '2026-06-28' } });
    const t3 = task({});
    const out = sortTasksByField([t1, t3, t2], 'date', 'asc');
    expect(out.map((t) => t.planning.due)).toEqual(['2026-06-28', '2026-07-01', undefined]);
  });

  it('date desc: furthest first, no-date last', () => {
    const t1 = task({ planning: { due: '2026-07-01' } });
    const t2 = task({ planning: { due: '2026-06-28' } });
    const out = sortTasksByField([t2, t1], 'date', 'desc');
    expect(out[0]?.planning.due).toBe('2026-07-01');
  });

  it('priority asc: A before F', () => {
    const out = sortTasksByField(
      [task({ priority: 'F' }), task({ priority: 'A' })],
      'priority',
      'asc',
    );
    expect(out[0]?.priority).toBe('A');
  });

  it('priority desc: F before A', () => {
    const out = sortTasksByField(
      [task({ priority: 'A' }), task({ priority: 'F' })],
      'priority',
      'desc',
    );
    expect(out[0]?.priority).toBe('F');
  });

  it('title asc: alphabetical', () => {
    const out = sortTasksByField(
      [task({ title: 'zebra' }), task({ title: 'apple' })],
      'title',
      'asc',
    );
    expect(out[0]?.title).toBe('apple');
  });

  it('tag asc: first tag alphabetical, untagged last', () => {
    const t1 = task({
      tags: ['#work'],
      source: { originalMarkdown: '- [ ] task #work', originalBlock: '- [ ] task #work' },
    });
    const t2 = task({
      tags: ['#art'],
      source: { originalMarkdown: '- [ ] task #art', originalBlock: '- [ ] task #art' },
    });
    const t3 = task({
      source: { originalMarkdown: '- [ ] task no tag', originalBlock: '- [ ] task no tag' },
    });
    const out = sortTasksByField([t1, t3, t2], 'tag', 'asc');
    expect((out[0]?.source.originalMarkdown.match(/#[\w/-]+/u) ?? [])[0]).toBe('#art');
    expect(out[2]?.source.originalMarkdown).toContain('no tag');
  });
});

describe('groupTasksByPriority', () => {
  it('returns groups for present priorities only', () => {
    const tasks = [
      task({ priority: 'A', title: 'high' }),
      task({ priority: 'D', title: 'normal' }),
    ];
    const groups = groupTasksByPriority(tasks);
    expect(groups.map((g) => g.label)).toContain('🔺 Highest');
    expect(groups.map((g) => g.label)).toContain('Normal');
    expect(groups.map((g) => g.label)).not.toContain('⏬ Lowest');
  });

  it('tasks with priority A appear in Highest group', () => {
    const t = task({ priority: 'A', title: 'urgent' });
    const groups = groupTasksByPriority([t]);
    const highest = groups.find((g) => g.label === '🔺 Highest');
    expect(highest?.tasks[0]?.title).toBe('urgent');
  });
});

describe('groupTasksByTag', () => {
  it('groups a standalone tag and keeps matching it if it later becomes a branch', () => {
    const next = task({ tags: ['#Next', '#idea'] });
    const blocked = task({ tags: ['#block'] });
    const selection = ['#next'];
    expect(groupTasksByTag([next, blocked], undefined, selection)).toEqual([
      { key: '#next', label: '#Next', tasks: [next] },
      { key: 'No tag', label: 'Ungrouped', tasks: [blocked] },
    ]);
    const later = task({ tags: ['#next/later'] });
    const groups = groupTasksByTag([next, blocked, later], undefined, selection);
    expect(groups.map((group) => group.key)).toEqual(['#next', '#next/later', 'No tag']);
  });

  it('uses exact and slash prefixes for groups without filtering tasks or replacing their tags', () => {
    const mixed = task({ tags: ['#project/a', '#Effort/m', '#project/A', '#other'] });
    const direct = task({ tags: ['#Project', '#project/b/deep'] });
    const other = task({ tags: ['#projects', '#project-a'] });
    const bare = task({});
    const tasks = [mixed, direct, other, bare];
    const groups = groupTasksByTag(tasks, '#project', ['#PROJECT', '#project/a', '#effort/m']);
    expect(groups.map((g) => [g.key, g.tasks])).toEqual([
      ['#effort/m', [mixed]],
      ['#project', [direct]],
      ['#project/a', [mixed]],
      ['#project/b/deep', [direct]],
      ['No tag', [other, bare]],
    ]);
    expect(groups[groups.length - 1]?.label).toBe('Ungrouped');
    expect(mixed.tags).toEqual(['#project/a', '#Effort/m', '#project/A', '#other']);
    expect(groupTasksByTag(tasks, '#project', [])).toEqual(groupTasksByTag(tasks, '#project'));
  });

  it('deduplicates tags and keeps the same header when the task order reverses', () => {
    const shared = task({ tags: ['#Work', '#personal', '#work', '#personal'] });
    const work = task({ tags: ['#WORK'] });
    const untagged = task({});
    expect(groupTasksByTag([shared, untagged, work])).toEqual([
      { key: '#personal', label: '#personal', tasks: [shared] },
      { key: '#work', label: '#WORK', tasks: [shared, work] },
      { key: 'No tag', label: 'No tag', tasks: [untagged] },
    ]);
    expect(groupTasksByTag([work, shared])[1]).toEqual({
      key: '#work',
      label: '#WORK',
      tasks: [work, shared],
    });
  });

  it('does not treat a child, a prefix or a similar tag as the selected tag', () => {
    const mixed = task({
      tags: ['#idea', '#idea/deep', '#ideas', '#Idea/DEEP', '#idea/deep/next'],
    });
    const single = task({ tags: ['#idea', '#Idea'] });
    expect(
      groupTasksByTag([mixed, single], '#IDEA').map((group) => [group.key, group.tasks]),
    ).toEqual([
      ['#idea', [single]],
      ['#idea/deep', [mixed]],
      ['#idea/deep/next', [mixed]],
      ['#ideas', [mixed]],
    ]);
  });

  it('only uses the selected tag for tasks without another tag', () => {
    const cs = task({ tags: ['#task/idea', '#task/cs'] });
    const work = task({ tags: ['#task/work', '#Task/Idea'] });
    const idea = task({ tags: ['#task/idea', '#TASK/IDEA'] });
    const otherGroups = [
      { key: '#task/cs', label: '#task/cs', tasks: [cs] },
      { key: '#task/work', label: '#task/work', tasks: [work] },
    ];
    expect(groupTasksByTag([cs, work], '#task/idea')).toEqual(otherGroups);
    expect(groupTasksByTag([idea, cs, work], '#task/idea')).toEqual([
      otherGroups[0],
      { key: '#task/idea', label: '#task/idea', tasks: [idea] },
      otherGroups[1],
    ]);
  });
});

describe('groupTasksByDate', () => {
  it('places a daily-note-only task in No date while retaining explicit due dates', () => {
    const groups = groupTasksByDate(
      [
        task({ title: 'daily-only', presentation: {} }),
        task({ title: 'due', planning: { due: '2026-06-26' } }),
      ],
      '2026-06-26',
      '2026-06-27',
    );
    expect(
      groups.find((group) => group.label === 'No date')?.tasks.map((task) => task.title),
    ).toEqual(['daily-only']);
    expect(
      groups.find((group) => group.label === 'Today')?.tasks.map((task) => task.title),
    ).toEqual(['due']);
  });

  it('returns Overdue group for tasks with past due date', () => {
    const t = task({ planning: { due: '2020-01-01' } });
    const groups = groupTasksByDate([t], '2026-06-26', '2026-06-27');
    expect(groups[0]?.label).toBe('Overdue');
    expect(groups[0]?.tasks).toHaveLength(1);
  });
});

it('uses Today membership for mixed dates only when grouping the Today list', () => {
  const scheduled = task({ planning: { due: '2026-07-20', scheduled: '2026-07-13' } });
  const overdue = task({ planning: { due: '2026-07-12', scheduled: '2026-07-13' } });
  expect(
    groupTasksByDate([scheduled, overdue], '2026-07-13', '2026-07-14', true).map((g) => [
      g.label,
      g.tasks,
    ]),
  ).toEqual([
    ['Overdue', [overdue]],
    ['Today', [scheduled]],
  ]);
  expect(groupTasksByDate([scheduled], '2026-07-13', '2026-07-14').map((g) => g.label)).toEqual([
    'Upcoming',
  ]);
});
