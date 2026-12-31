// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import type { CalendarSettings, TagGroup } from '../src/settings/types';
import {
  discoveredPrefixGroupId,
  discoveredTagGroupId,
  resolveEffectiveTagGroups,
  tagMatchesGroup,
} from '../src/tags/effectiveTagGroups';
import { expectDefined } from './helpers';

function settings(overrides: Partial<CalendarSettings> = {}): CalendarSettings {
  return { ...structuredClone(DEFAULT_SETTINGS), ...overrides };
}

function summary(group: ReturnType<typeof resolveEffectiveTagGroups>[number]) {
  return {
    id: group.id,
    name: group.name,
    mode: group.mode,
    prefix: group.prefix,
    tags: group.tags,
    origin: group.origin,
    archived: group.archived,
  };
}

describe('resolveEffectiveTagGroups', () => {
  it('discovers a nested tag as a standalone leaf when its numeric root is not a tag', () => {
    const groups = resolveEffectiveTagGroups(settings(), ['#2026/Idea', '#2026/idea']);
    expect(groups).toEqual([
      expect.objectContaining({
        id: discoveredTagGroupId('#2026/idea'),
        mode: 'manual',
        tags: ['#2026/Idea'],
      }),
    ]);
    expect(tagMatchesGroup('#2026/idea', expectDefined(groups[0]))).toBe(true);
  });

  it('discovers standalone tags and one stable top-prefix group independent of tag order', () => {
    const configured = settings();
    const first = resolveEffectiveTagGroups(configured, [
      '#home',
      '#work/client',
      '#work/client/urgent',
    ]);
    const second = resolveEffectiveTagGroups(configured, [
      '#work/client/urgent',
      '#home',
      '#work/client',
    ]);

    expect(first.map(summary)).toEqual([
      {
        id: discoveredTagGroupId('#home'),
        name: 'home',
        mode: 'manual',
        prefix: undefined,
        tags: ['#home'],
        origin: 'discovered',
        archived: false,
      },
      {
        id: discoveredPrefixGroupId('work'),
        name: 'work',
        mode: 'prefix',
        prefix: 'work',
        tags: undefined,
        origin: 'discovered',
        archived: false,
      },
    ]);
    expect(second.map((group) => group.id)).toEqual(first.map((group) => group.id));
  });

  it('lets configured groups claim tags without automatic duplicates even while archived', () => {
    const tagGroups: TagGroup[] = [
      { id: 'work', name: 'Clients', mode: 'prefix', prefix: 'work' },
      {
        id: 'manual-a',
        name: 'Manual A',
        mode: 'manual',
        tags: ['#manual-only', '#shared'],
        archived: true,
      },
      { id: 'manual-b', name: 'Manual B', mode: 'manual', tags: ['#shared'] },
    ];

    expect(
      resolveEffectiveTagGroups(settings({ tagGroups }), [
        '#work/client',
        '#manual-only',
        '#shared',
        '#free',
      ]).map(summary),
    ).toEqual([
      expect.objectContaining({ id: 'work', origin: 'configured', archived: false }),
      expect.objectContaining({ id: 'manual-a', origin: 'configured', archived: true }),
      expect.objectContaining({ id: 'manual-b', origin: 'configured', archived: false }),
      expect.objectContaining({ id: discoveredTagGroupId('#free'), origin: 'discovered' }),
    ]);
  });

  it('exposes canonical selectors for previously saved noncanonical groups', () => {
    const groups = resolveEffectiveTagGroups(
      settings({
        tagGroups: [
          { id: 'prefix', name: 'Prefix', mode: 'prefix', prefix: '##work' },
          { id: 'manual', name: 'Manual', mode: 'manual', tags: ['home', '##later', '#home'] },
        ],
      }),
      ['#work/client', '#home', '#later'],
    );

    expect(groups.map(summary)).toEqual([
      expect.objectContaining({ id: 'prefix', prefix: 'work' }),
      expect.objectContaining({ id: 'manual', tags: ['#home', '#later'] }),
    ]);
  });

  it('preserves configured nested prefixes and discovers descendants beyond exact manual claims', () => {
    const configured = settings({
      tagGroups: [
        { id: 'nested', name: 'Client', mode: 'prefix', prefix: 'work/client' },
        { id: 'exact', name: 'Work root', mode: 'manual', tags: ['#work'] },
      ],
    });

    const groups = resolveEffectiveTagGroups(configured, [
      '#work',
      '#work/client/urgent',
      '#work/other',
    ]);
    expect(groups.map(summary)).toEqual([
      expect.objectContaining({ id: 'nested', prefix: 'work/client', origin: 'configured' }),
      expect.objectContaining({ id: 'exact', tags: ['#work'], origin: 'configured' }),
      expect.objectContaining({
        id: discoveredPrefixGroupId('work'),
        prefix: 'work',
        origin: 'discovered',
      }),
    ]);
    const automatic = expectDefined(
      groups.find(({ id }) => id === discoveredPrefixGroupId('work')),
    );
    expect(tagMatchesGroup('#work', automatic)).toBe(true);
    expect(tagMatchesGroup('#work/client/urgent', automatic)).toBe(true);
    expect(tagMatchesGroup('#work/other', automatic)).toBe(true);
  });

  it('keeps zero-task archived branches restorable and suppresses future descendants', () => {
    const configured = settings({ archivedTagPrefixes: ['work'] });

    const empty = resolveEffectiveTagGroups(configured, []);
    const afterReload = resolveEffectiveTagGroups(configured, ['#work/new', '#home']);

    expect(empty.map(summary)).toEqual([
      expect.objectContaining({
        id: discoveredPrefixGroupId('work'),
        prefix: 'work',
        archived: true,
      }),
    ]);
    expect(afterReload.map(summary)).toEqual([
      expect.objectContaining({ id: discoveredTagGroupId('#home'), archived: false }),
      expect.objectContaining({ id: discoveredPrefixGroupId('work'), archived: true }),
    ]);
  });

  it('retains a promoted discovered id as configured identity', () => {
    const id = discoveredPrefixGroupId('work');
    const configured = settings({
      tagGroups: [{ id, name: 'Focused work', color: '#ff0000', mode: 'prefix', prefix: 'work' }],
    });

    expect(resolveEffectiveTagGroups(configured, ['#work/client']).map(summary)).toEqual([
      expect.objectContaining({ id, name: 'Focused work', origin: 'configured', archived: false }),
    ]);
  });

  it.each([
    {
      configured: {
        id: discoveredPrefixGroupId('work'),
        name: 'Focused work',
        mode: 'prefix' as const,
        prefix: 'focus',
      },
      observed: '#work/new',
      selector: 'work',
    },
    {
      configured: {
        id: discoveredTagGroupId('#home'),
        name: 'House',
        mode: 'manual' as const,
        tags: ['#house'],
      },
      observed: '#home',
      selector: '#home',
    },
  ])(
    'allocates a unique discovered identity when a promoted $selector id is reused',
    (scenario) => {
      const groups = resolveEffectiveTagGroups(settings({ tagGroups: [scenario.configured] }), [
        scenario.observed,
      ]);

      expect(new Set(groups.map(({ id }) => id)).size).toBe(groups.length);
      expect(groups).toEqual([
        expect.objectContaining({ id: scenario.configured.id, origin: 'configured' }),
        expect.objectContaining({ origin: 'discovered' }),
      ]);
      expect(groups[1]?.id).not.toBe(scenario.configured.id);
    },
  );

  it('retains full prefix membership after appearance promotion', () => {
    const id = discoveredPrefixGroupId('work');
    const configured = settings({
      tagGroups: [
        { id: 'client', name: 'Client', mode: 'prefix', prefix: 'work/client' },
        { id, name: 'Focused work', color: '#ff0000', mode: 'prefix', prefix: 'work' },
      ],
    });
    const groups = resolveEffectiveTagGroups(configured, ['#work/client/urgent', '#work/other']);
    const promoted = expectDefined(groups.find((group) => group.id === id));

    expect(tagMatchesGroup('#work/client/urgent', promoted)).toBe(true);
    expect(tagMatchesGroup('#work/other', promoted)).toBe(true);
  });
});

describe('case-compatible discovery', () => {
  it('uses one deterministic discovered identity while preserving representative spelling', () => {
    const groups = resolveEffectiveTagGroups(settings({ tagGroups: [] }), ['#work', '#Work']);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.id).toBe(discoveredTagGroupId('#work'));
    expect(tagMatchesGroup('#WORK', expectDefined(groups[0]))).toBe(true);
  });
});

it('uses one authored representative for case-equivalent archived and observed prefixes', () => {
  const settings = { ...DEFAULT_SETTINGS, tagGroups: [], archivedTagPrefixes: ['Work'] };
  const groups = resolveEffectiveTagGroups(settings, ['#work/子', '#Work/Other']);
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ id: 'discovered:prefix:work', name: 'Work', archived: true });
});
