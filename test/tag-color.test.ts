// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import type { TagGroup } from '../src/settings/types';
import { resolveEffectiveTagGroups } from '../src/tags/effectiveTagGroups';
import {
  colorForTag,
  tagAppearanceFor,
  tagColorFor,
  tagColorForGroups,
} from '../src/tags/tagColor';

describe('tagColorFor', () => {
  const groups: TagGroup[] = [
    { id: '1', name: 'Work', mode: 'prefix', prefix: 'work', color: '#3498db' },
    { id: '2', name: 'Personal', mode: 'manual', tags: ['#personal'], color: '#2ecc71' },
  ];

  it('matches a prefix-mode group, including sub-tags', () => {
    expect(tagColorFor(['#work/dev'], groups)).toBe('#3498db');
    expect(tagColorFor(['#work'], groups)).toBe('#3498db');
  });

  it('matches a manual-mode group', () => {
    expect(tagColorFor(['#personal'], groups)).toBe('#2ecc71');
  });

  it('returns undefined when no tag is present', () => {
    expect(tagColorFor([], groups)).toBeUndefined();
  });

  it('returns undefined when the tag matches no group', () => {
    expect(tagColorFor(['#other'], groups)).toBeUndefined();
  });

  it('uses the first tag when a line has multiple', () => {
    expect(tagColorFor(['#work', '#personal'], groups)).toBe('#3498db');
  });
});

describe('colorForTag', () => {
  const groups: TagGroup[] = [
    { id: '1', name: 'Work', mode: 'prefix', prefix: 'work', color: '#3498db' },
    { id: '2', name: 'Personal', mode: 'manual', tags: ['#personal'], color: '#2ecc71' },
  ];

  it('matches a prefix-mode group by exact prefix or sub-tag', () => {
    expect(colorForTag('#work', groups)).toBe('#3498db');
    expect(colorForTag('#work/deep', groups)).toBe('#3498db');
  });

  it('matches a manual-mode group', () => {
    expect(colorForTag('#personal', groups)).toBe('#2ecc71');
  });

  it('returns undefined when no group matches', () => {
    expect(colorForTag('#other', groups)).toBeUndefined();
  });
});

it('keeps configured-only colors equal to catalog colors under normalization and ordering', () => {
  const groups: TagGroup[] = [
    { id: 'manual', name: 'Manual', mode: 'manual', tags: ['MANUAL'], color: '#112233' },
    { id: 'parent', name: 'Parent', mode: 'prefix', prefix: 'WORK', color: '#445566' },
    { id: 'nested', name: 'Nested', mode: 'prefix', prefix: 'work/deep', color: '#778899' },
    { id: 'plain', name: 'Plain', mode: 'manual', tags: ['#plain'] },
    { id: 'later', name: 'Later', mode: 'manual', tags: ['#plain'], color: '#abcdef' },
  ];
  const settings = { ...DEFAULT_SETTINGS, tagGroups: groups };
  const effective = resolveEffectiveTagGroups(settings, [
    '#manual',
    '#work/deep/client',
    '#plain',
    '#free',
  ]);
  for (const [tag, want] of [
    ['#manual', '#112233'],
    ['#WORK/deep/client', '#778899'],
    ['#plain', undefined],
    ['#free', undefined],
  ] as const) {
    expect(colorForTag(tag, groups)).toBe(want);
    expect(tagColorForGroups(tag, effective)).toBe(want);
  }
});

describe('nested tag appearance', () => {
  const parent: TagGroup = {
    id: 'tasks',
    name: 'Tasks',
    mode: 'prefix',
    prefix: 'task',
    color: '#5487e8',
    tagOverrides: {
      '#task/work': { color: '#41ae81' },
      '#task/work/idea': { displayName: 'Idea' },
    },
  };
  const groups = [parent];

  it('uses the first tag and inherits across skipped segments with slash boundaries', () => {
    expect(tagColorFor(['#Task/Work/Idea', '#other'], groups)).toBe('#41ae81');
    expect(tagColorFor(['#unused', '#task/work'], groups)).toBeUndefined();
    expect(colorForTag('#task/worker', groups)).toBe('#5487e8');
    expect(colorForTag('Task/WORK/missing/sub', groups)).toBe('#41ae81');
    expect(
      tagColorForGroups(
        '#Task/Work/Idea',
        resolveEffectiveTagGroups({ ...DEFAULT_SETTINGS, tagGroups: groups }, []),
      ),
    ).toBe('#41ae81');
  });

  it('shows an explicit color separately from its reset value and never inherits names', () => {
    expect(tagAppearanceFor('Task/WORK', groups)).toEqual({
      color: '#41ae81',
      ownColor: '#41ae81',
      inheritedColor: '#5487e8',
    });
    expect(tagAppearanceFor('#task/work/IDEA', groups)).toEqual({
      displayName: 'Idea',
      color: '#41ae81',
      inheritedColor: '#41ae81',
    });
    expect(tagAppearanceFor('#task/work/idea/plans', groups)).toEqual({
      color: '#41ae81',
      inheritedColor: '#41ae81',
    });
  });

  it('prefers an explicit path over its group and a nested prefix over a broader group in both orders', () => {
    const nested: TagGroup = {
      id: 'work',
      name: 'Work',
      mode: 'prefix',
      prefix: 'Task/Work',
      color: '#112233',
    };
    const child: TagGroup = { ...nested, id: 'child', prefix: 'task/work/idea', color: '#7799aa' };
    const blank: TagGroup = {
      id: 'blank',
      name: 'Blank',
      mode: 'prefix',
      prefix: 'task/work/more',
    };
    for (const list of [
      [parent, nested, child, blank],
      [blank, child, nested, parent],
    ]) {
      expect(tagAppearanceFor('#task/work', list)).toEqual({
        color: '#41ae81',
        ownColor: '#41ae81',
        inheritedColor: '#112233',
      });
      expect(colorForTag('#task/work/more/deeper', list)).toBe('#41ae81');
      expect(colorForTag('#task/work/idea/sub', list)).toBe('#7799aa');
    }
  });

  it('matches legacy manual entries containing multiple tags in raw and effective catalogs', () => {
    const stored: TagGroup[] = [
      {
        id: 'manual',
        name: 'Manual',
        mode: 'manual',
        tags: ['#one #two'],
        color: '#114433',
        tagOverrides: { '#two': { color: '#eabf45' } },
      },
    ];
    const effective = resolveEffectiveTagGroups({ ...DEFAULT_SETTINGS, tagGroups: stored }, []);
    for (const [tag, expected] of [
      ['#one', '#114433'],
      ['#TWO', '#eabf45'],
      ['#two/sub', undefined],
    ] as const) {
      expect(tagColorForGroups(tag, effective)).toBe(expected);
      expect(colorForTag(tag, stored)).toBe(expected);
    }
  });

  it('keeps manual membership exact and does not use a group name as an alias', () => {
    const manual: TagGroup = {
      id: 'one',
      name: 'Manual',
      mode: 'manual',
      tags: ['#task/work/plan'],
      color: '#114433',
    };
    const list = [parent, manual, { ...manual, id: 'two', color: '#556677' }];
    expect(tagAppearanceFor('#task/work/plan', list)).toEqual({
      color: '#114433',
      inheritedColor: '#114433',
    });
    expect(colorForTag('#task/work/plan/sub', list)).toBe('#41ae81');
  });

  it('keeps dormant entries out of the result, trims names and skips malformed fields', () => {
    const malformed = {
      ...parent,
      tagOverrides: {
        '#other': { displayName: 'Dormant', color: '#eabf45' },
        '#task/idea': { displayName: 42, color: 'invalid' },
        '#task/plan': { displayName: ' Plan  ', color: false },
        '#task/null': null,
      },
    } as unknown as TagGroup;
    expect(tagAppearanceFor('#other', [malformed])).toEqual({});
    expect(tagAppearanceFor('#task/idea', [malformed])).toEqual({
      color: '#5487e8',
      inheritedColor: '#5487e8',
    });
    expect(tagAppearanceFor('#task/plan', [malformed])).toEqual({
      displayName: 'Plan',
      color: '#5487e8',
      inheritedColor: '#5487e8',
    });
    expect(colorForTag('#task/null', [malformed])).toBe('#5487e8');
  });
});
