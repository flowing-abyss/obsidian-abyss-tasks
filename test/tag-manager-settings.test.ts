// @vitest-environment node
import { deferred, expectDefined } from './helpers';
// test/tag-manager-settings.test.ts
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { resolveEffectiveTagGroups } from '../src/tags/effectiveTagGroups';
import { tagAppearanceFor } from '../src/tags/tagColor';
import { TagManager } from '../src/tags/TagManager';

function makeManager(overrides: Partial<typeof DEFAULT_SETTINGS> = {}) {
  const settings = {
    ...DEFAULT_SETTINGS,
    pinnedTags: [...(overrides.pinnedTags ?? DEFAULT_SETTINGS.pinnedTags)],
    archivedTags: [...(overrides.archivedTags ?? DEFAULT_SETTINGS.archivedTags)],
    archivedTagPrefixes: [
      ...(overrides.archivedTagPrefixes ?? DEFAULT_SETTINGS.archivedTagPrefixes),
    ],
    ...overrides,
  };
  const save = vi.fn().mockResolvedValue(undefined);
  // App is not needed for settings-only tests; pass null cast
  const tm = new TagManager(null as never, settings, save, {
    check: () => 'ready',
    apply: async (_change, applyLive) => {
      applyLive();
    },
  });
  return { tm, settings, save };
}

describe('TagManager.createManualGroup', () => {
  it('adds a manual group with a normalized tag and saves', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [] });
    await tm.createManualGroup('Work Stuff');
    expect(settings.tagGroups).toHaveLength(1);
    expect(expectDefined(settings.tagGroups[0]).mode).toBe('manual');
    expect(expectDefined(settings.tagGroups[0]).name).toBe('Work Stuff');
    expect(expectDefined(settings.tagGroups[0]).tags).toEqual(['#work-stuff']);
    expect(save).toHaveBeenCalledOnce();
  });

  it('ignores an empty name', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [] });
    await tm.createManualGroup('   ');
    expect(settings.tagGroups).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('generates unique ids across calls', async () => {
    const { tm, settings } = makeManager({ tagGroups: [] });
    await tm.createManualGroup('A');
    await tm.createManualGroup('B');
    expect(expectDefined(settings.tagGroups[0]).id).not.toBe(
      expectDefined(settings.tagGroups[1]).id,
    );
  });
});

describe('TagManager.pinTag', () => {
  it('adds tag to pinnedTags and saves', async () => {
    const { tm, settings, save } = makeManager();
    await tm.pinTag('#task/next');
    expect(settings.pinnedTags).toContain('#task/next');
    expect(save).toHaveBeenCalledOnce();
  });

  it('does not duplicate if already pinned', async () => {
    const { tm, settings, save } = makeManager({ pinnedTags: ['#task/next'] });
    await tm.pinTag('#task/next');
    expect(settings.pinnedTags).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('TagManager.unpinTag', () => {
  it('removes tag from pinnedTags and saves', async () => {
    const { tm, settings, save } = makeManager({ pinnedTags: ['#task/next', '#task/wait'] });
    await tm.unpinTag('#task/next');
    expect(settings.pinnedTags).toEqual(['#task/wait']);
    expect(save).toHaveBeenCalledOnce();
  });

  it('no-ops if tag not pinned', async () => {
    const { tm, settings, save } = makeManager();
    await tm.unpinTag('#task/next');
    expect(settings.pinnedTags).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('TagManager.reorderPinnedTags', () => {
  it('moves pins before and after targets in both directions', async () => {
    const { tm, settings, save } = makeManager({ pinnedTags: ['#one', '#two', '#three'] });

    await tm.reorderPinnedTags('#three', '#one', 'before');
    expect(settings.pinnedTags).toEqual(['#three', '#one', '#two']);
    await tm.reorderPinnedTags('#three', '#two', 'after');
    expect(settings.pinnedTags).toEqual(['#one', '#two', '#three']);
    await tm.reorderPinnedTags('#one', '#three', 'before');
    expect(settings.pinnedTags).toEqual(['#two', '#one', '#three']);
    await tm.reorderPinnedTags('#two', '#three', 'after');
    expect(settings.pinnedTags).toEqual(['#one', '#three', '#two']);
    expect(save).toHaveBeenCalledTimes(4);
  });

  it('ignores missing, identical, and already adjacent placements', async () => {
    const { tm, settings, save } = makeManager({ pinnedTags: ['#one', '#two', '#three'] });
    const original = settings.pinnedTags;

    await tm.reorderPinnedTags('#one', '#ONE', 'after');
    await tm.reorderPinnedTags('#missing', '#two', 'before');
    await tm.reorderPinnedTags('#one', '#missing', 'before');
    await tm.reorderPinnedTags('#one', '#two', 'before');
    await tm.reorderPinnedTags('#three', '#two', 'after');

    expect(settings.pinnedTags).toBe(original);
    expect(save).not.toHaveBeenCalled();
  });

  it('uses case-insensitive identity while preserving stored spelling and untouched hidden pins', async () => {
    const { tm, settings } = makeManager({
      pinnedTags: ['#One', '#hidden', '#TWO', '#three'],
      archivedTags: ['#hidden'],
    });

    await tm.reorderPinnedTags('#two', '#one', 'before');

    expect(settings.pinnedTags).toEqual(['#TWO', '#One', '#hidden', '#three']);
    expect(settings.archivedTags).toEqual(['#hidden']);
  });

  it('rolls back a failed save but preserves a newer saved order', async () => {
    const failed = makeManager({ pinnedTags: ['#one', '#two', '#three'] });
    failed.save.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(failed.tm.reorderPinnedTags('#three', '#one', 'before')).rejects.toThrow(
      'storage unavailable',
    );
    expect(failed.settings.pinnedTags).toEqual(['#one', '#two', '#three']);

    let rejectSave!: (error: Error) => void;
    const firstSave = new Promise<void>((_resolve, reject) => {
      rejectSave = reject;
    });
    const newer = makeManager({ pinnedTags: ['#one', '#two', '#three'] });
    newer.save.mockReturnValueOnce(firstSave).mockResolvedValueOnce(undefined);
    const first = newer.tm.reorderPinnedTags('#three', '#one', 'before');
    await newer.tm.reorderPinnedTags('#two', '#one', 'before');
    rejectSave(new Error('storage unavailable'));
    await expect(first).rejects.toThrow('storage unavailable');
    expect(newer.settings.pinnedTags).toEqual(['#three', '#two', '#one']);
  });
});

describe('TagManager.archiveTag', () => {
  it('adds tag to archivedTags, removes from pinnedTags, and saves', async () => {
    const { tm, settings, save } = makeManager({ pinnedTags: ['#task/next'] });
    await tm.archiveTag('#task/next');
    expect(settings.archivedTags).toContain('#task/next');
    expect(settings.pinnedTags).not.toContain('#task/next');
    expect(save).toHaveBeenCalledOnce();
  });

  it('does not duplicate if already archived', async () => {
    const { tm, settings, save } = makeManager({ archivedTags: ['#task/next'] });
    await tm.archiveTag('#task/next');
    expect(settings.archivedTags).toHaveLength(1);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('TagManager.unarchiveTag', () => {
  it('removes tag from archivedTags and saves', async () => {
    const { tm, settings, save } = makeManager({ archivedTags: ['#task/next'] });
    await tm.unarchiveTag('#task/next');
    expect(settings.archivedTags).toEqual([]);
    expect(save).toHaveBeenCalledOnce();
  });

  it('no-ops if tag not archived', async () => {
    const { tm, save } = makeManager();
    await tm.unarchiveTag('#task/next');
    expect(save).not.toHaveBeenCalled();
  });
});

describe('TagManager effective group archives', () => {
  it('archives a discovered prefix durably without materializing the group', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [], pinnedTags: ['#work/pinned'] });

    await tm.archiveGroup({
      id: 'discovered:prefix:work',
      name: 'work',
      mode: 'prefix',
      prefix: 'work',
      origin: 'discovered',
      archived: false,
    });

    expect(settings.archivedTagPrefixes).toEqual(['work']);
    expect(settings.tagGroups).toEqual([]);
    expect(settings.pinnedTags).toEqual(['#work/pinned']);
    expect(save).toHaveBeenCalledOnce();
  });

  it('archives and restores a configured manual group without losing its metadata', async () => {
    const group = {
      id: 'manual',
      name: 'Manual',
      color: '#ff0000',
      mode: 'manual' as const,
      tags: ['#only', '#shared'],
    };
    const { tm, settings } = makeManager({ tagGroups: [group] });

    await tm.archiveGroup({ ...group, origin: 'configured', archived: false });
    expect(settings.tagGroups[0]).toEqual({ ...group, archived: true });
    await tm.unarchiveGroup('manual');
    expect(settings.tagGroups[0]).toEqual({ ...group, archived: false });
  });

  it('rolls back only its archive mutation when saving fails and preserves a newer edit', async () => {
    let rejectSave!: (error: Error) => void;
    const failed = new Promise<void>((_resolve, reject) => {
      rejectSave = reject;
    });
    const { tm, settings, save } = makeManager();
    save.mockReturnValueOnce(failed).mockResolvedValueOnce(undefined);

    const archive = tm.archiveTag('#first');
    await tm.pinTag('#newer');
    rejectSave(new Error('storage unavailable'));
    await expect(archive).rejects.toThrow('storage unavailable');

    expect(settings.archivedTags).toEqual(['#first']);
    expect(settings.pinnedTags).toEqual(['#newer']);
  });

  it('rolls back an archive mutation when its save is still the latest revision', async () => {
    const { tm, settings, save } = makeManager();
    save.mockRejectedValueOnce(new Error('storage unavailable'));

    await expect(tm.archiveTag('#first')).rejects.toThrow('storage unavailable');

    expect(settings.archivedTags).toEqual([]);
  });

  it('restores a hash-prefixed archived branch without requiring canonical stored spelling', async () => {
    const { tm, settings } = makeManager({ archivedTagPrefixes: ['#work'] });

    await tm.unarchiveGroup('discovered:prefix:work');

    expect(settings.archivedTagPrefixes).toEqual([]);
  });

  it('archives a reused old prefix without targeting the renamed promoted group', async () => {
    const promoted = {
      id: 'discovered:prefix:work',
      name: 'Focused work',
      mode: 'prefix' as const,
      prefix: 'focus',
    };
    const { tm, settings } = makeManager({ tagGroups: [promoted] });
    const groups = resolveEffectiveTagGroups(settings, ['#focus/client', '#work/new']);
    const reused = expectDefined(
      groups.find((group) => group.origin === 'discovered' && group.prefix === 'work'),
    );

    await tm.archiveGroup(reused);

    expect(settings.tagGroups).toEqual([promoted]);
    expect(settings.archivedTagPrefixes).toEqual(['work']);
  });
});

describe('TagManager effective group ordering', () => {
  it('preserves preceding discovered groups when one is moved before another', async () => {
    const { tm, settings } = makeManager({ tagGroups: [] });
    const effective = resolveEffectiveTagGroups(settings, ['#a', '#b', '#c']);
    const ids = effective.map((group) => group.id);

    await tm.reorderGroups(expectDefined(ids[2]), expectDefined(ids[1]), effective);

    expect(
      resolveEffectiveTagGroups(settings, ['#a', '#b', '#c']).map((group) => group.name),
    ).toEqual(['a', 'c', 'b']);
  });
});

describe('TagManager configured group mutations', () => {
  const first = { id: 'first', name: 'First', mode: 'prefix' as const, prefix: 'first' };
  const second = { id: 'second', name: 'Second', mode: 'prefix' as const, prefix: 'second' };

  it('rolls back latest failed additions and deletions', async () => {
    const add = makeManager({ tagGroups: [] });
    add.save.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(add.tm.addGroup(first)).rejects.toThrow('storage unavailable');
    expect(add.settings.tagGroups).toEqual([]);

    const remove = makeManager({ tagGroups: [first] });
    remove.save.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(remove.tm.deleteGroup(first.id)).rejects.toThrow('storage unavailable');
    expect(remove.settings.tagGroups).toEqual([first]);
  });

  it('preserves newer configured-group edits when an older save fails', async () => {
    let rejectAdd!: (error: Error) => void;
    const pendingAdd = new Promise<void>((_resolve, reject) => {
      rejectAdd = reject;
    });
    const add = makeManager({ tagGroups: [] });
    add.save.mockReturnValueOnce(pendingAdd).mockResolvedValueOnce(undefined);
    const olderAdd = add.tm.addGroup(first);
    await add.tm.addGroup(second);
    rejectAdd(new Error('older save failed'));
    await expect(olderAdd).rejects.toThrow('older save failed');
    expect(add.settings.tagGroups).toEqual([first, second]);

    let rejectDelete!: (error: Error) => void;
    const pendingDelete = new Promise<void>((_resolve, reject) => {
      rejectDelete = reject;
    });
    const remove = makeManager({ tagGroups: [first] });
    remove.save.mockReturnValueOnce(pendingDelete).mockResolvedValueOnce(undefined);
    const olderDelete = remove.tm.deleteGroup(first.id);
    await remove.tm.addGroup(second);
    rejectDelete(new Error('older save failed'));
    await expect(olderDelete).rejects.toThrow('older save failed');
    expect(remove.settings.tagGroups).toEqual([second]);
  });
});

describe('ordinary manual input compatibility', () => {
  it('preserves Unicode labels as valid tags and refuses empty segments without saving', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [] });
    await tm.createManualGroup('Работа café/子');
    expect(settings.tagGroups[0]?.tags).toEqual(['#работа-café/子']);
    const before = structuredClone(settings.tagGroups);
    await expect(tm.createManualGroup('bad//child')).rejects.toThrow();
    expect(settings.tagGroups).toEqual(before);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('TagManager.updateTagAppearance', () => {
  const parentGroup = {
    id: 'tasks',
    name: 'Tasks',
    mode: 'prefix' as const,
    prefix: 'task',
    color: '#5487e8',
  };

  it('promotes only on change and prunes the last explicit field on reset', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [] });
    const parent = expectDefined(resolveEffectiveTagGroups(settings, ['#task/Idea'])[0]);
    await tm.updateTagAppearance(parent, '#task/Idea', { displayName: '  ', color: null });
    expect(settings.tagGroups).toEqual([]);
    await tm.updateTagAppearance(parent, '#task/Idea', { displayName: 'Idea' });
    expect(settings.tagGroups[0]?.tagOverrides).toEqual({ '#task/idea': { displayName: 'Idea' } });
    expect(settings.tagGroups[0]?.id).toBe(parent.id);
    await tm.updateTagAppearance(parent, '#TASK/idea', { displayName: ' Idea ' });
    expect(save).toHaveBeenCalledOnce();
    await tm.updateTagAppearance(parent, '#TASK/idea', { color: '#eabf45' });
    await tm.updateTagAppearance(parent, '#task/idea', { displayName: '  ' });
    expect(settings.tagGroups[0]?.tagOverrides).toEqual({ '#task/idea': { color: '#eabf45' } });
    await tm.updateTagAppearance(parent, '#task/idea', { color: null });
    expect(settings.tagGroups[0]?.tagOverrides).toBeUndefined();
  });

  it.each([
    { tagOverrides: 'invalid' },
    { tagOverrides: ['invalid'] },
    { tagOverrides: { '#task/idea': 'invalid' } },
    { tagOverrides: { '#task/idea': ['invalid'] } },
  ])(
    'replaces malformed overrides without copying numeric keys ($tagOverrides)',
    async ({ tagOverrides }) => {
      const { tm, settings } = makeManager({
        tagGroups: [{ ...parentGroup, tagOverrides: tagOverrides as never }],
      });
      const parent = expectDefined(resolveEffectiveTagGroups(settings, [])[0]);
      await tm.updateTagAppearance(parent, '#task/idea', { displayName: 'Idea' });
      expect(settings.tagGroups[0]?.tagOverrides).toEqual({
        '#task/idea': { displayName: 'Idea' },
      });
    },
  );

  it('ignores a malformed entry ahead of the actual owner when displaying and editing', async () => {
    const { tm, settings } = makeManager({
      tagGroups: [
        { ...parentGroup, tagOverrides: { '#task/work/idea': 'invalid' as never } },
        {
          ...parentGroup,
          id: 'work',
          prefix: 'task/work',
          tagOverrides: { '#task/work/idea': { displayName: 'Idea' } },
        },
      ],
    });
    const root = expectDefined(resolveEffectiveTagGroups(settings, [])[0]);
    expect(tagAppearanceFor('#task/work/idea', settings.tagGroups).displayName).toBe('Idea');
    await tm.updateTagAppearance(root, '#task/work/idea', { color: '#41ae81' });
    expect(settings.tagGroups[1]?.tagOverrides).toEqual({
      '#task/work/idea': { displayName: 'Idea', color: '#41ae81' },
    });
  });

  it('updates the active owner and stores new entries under the nearest configured prefix', async () => {
    const { tm, settings } = makeManager({
      tagGroups: [
        { ...parentGroup, tagOverrides: { '#task/work/idea': { displayName: 'Idea' } } },
        { ...parentGroup, id: 'work', prefix: 'task/work' },
      ],
    });
    const [root, work] = resolveEffectiveTagGroups(settings, []);
    await tm.updateTagAppearance(expectDefined(work), '#Task/work/idea', { color: '#eabf45' });
    await tm.updateTagAppearance(expectDefined(root), 'task/work/later', {
      displayName: '  Later ',
    });
    expect(settings.tagGroups[0]?.tagOverrides).toEqual({
      '#task/work/idea': { displayName: 'Idea', color: '#eabf45' },
    });
    expect(settings.tagGroups[1]?.tagOverrides).toEqual({
      '#task/work/later': { displayName: 'Later' },
    });
  });

  it('keeps extensions and dormant entries across archive, disappearance, edit and reorder', async () => {
    const stored = {
      ...parentGroup,
      future: 'keep',
      tagOverrides: {
        '#task/idea': { displayName: 'Idea', extension: 42 },
        '#else': { displayName: 'Else' },
      },
    };
    const { tm, settings } = makeManager({ tagGroups: [stored] });
    const parent = expectDefined(resolveEffectiveTagGroups(settings, ['#task/idea'])[0]);
    await tm.archiveTag('#task/idea');
    await tm.archiveGroup(parent);
    await tm.updateTagAppearance(parent, '#task/idea', { displayName: null });
    const effective = resolveEffectiveTagGroups(settings, ['#other']);
    await tm.reorderGroups(parent.id, expectDefined(effective[1]).id, effective);
    expect(settings.tagGroups[1]).toEqual({
      ...parentGroup,
      archived: true,
      future: 'keep',
      tagOverrides: { '#task/idea': { extension: 42 }, '#else': { displayName: 'Else' } },
    });
  });

  it('uses the same reactivated owner for a tag and its descendants through color reset', async () => {
    const { tm, settings } = makeManager({
      tagGroups: [
        {
          id: 'deeper',
          name: 'Idea',
          mode: 'prefix',
          prefix: 'task/work/idea',
          tagOverrides: { '#task/work': { color: '#eabf45' } },
        },
        {
          ...parentGroup,
          color: '#41ae81',
          tagOverrides: { '#task/work': { displayName: 'Work' } },
        },
        {
          id: 'later',
          name: 'Later',
          mode: 'prefix',
          prefix: 'task',
          tagOverrides: { '#task/work': { color: '#e05252' } },
        },
      ],
    });
    const owner = expectDefined(resolveEffectiveTagGroups(settings, [])[1]);
    const assertColor = (expected: string): void => {
      expect(tagAppearanceFor('#task/work', settings.tagGroups).color).toBe(expected);
      expect(tagAppearanceFor('#task/work/idea', settings.tagGroups).inheritedColor).toBe(expected);
    };
    await tm.updateGroup(owner, { prefix: 'other' });
    assertColor('#e05252');
    await tm.updateGroup(owner, { prefix: 'task' });
    assertColor('#41ae81');
    await tm.updateTagAppearance(owner, '#task/work', { color: '#112233' });
    assertColor('#112233');
    await tm.updateTagAppearance(owner, '#task/work', { color: null });
    assertColor('#41ae81');
    await tm.updateTagAppearance(owner, '#task/work', { displayName: null });
    assertColor('#e05252');
  });

  it('does not re-create a stale group after its selector changes', async () => {
    const { tm, settings } = makeManager({
      tagGroups: [{ ...parentGroup, tagOverrides: { '#task/old': { displayName: 'Old' } } }],
    });
    const parent = expectDefined(resolveEffectiveTagGroups(settings, ['#task/idea'])[0]);
    await tm.updateGroup(parent, { prefix: 'work' });
    await tm.updateTagAppearance(parent, '#task/idea', { displayName: 'Idea' });
    expect(settings.tagGroups).toEqual([
      { ...parentGroup, prefix: 'work', tagOverrides: { '#task/old': { displayName: 'Old' } } },
    ]);
  });

  it('restores a failed promotion when the later edit rejects first', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [] });
    const parent = expectDefined(resolveEffectiveTagGroups(settings, ['#task/idea'])[0]);
    const older = deferred<void>();
    save
      .mockImplementationOnce(async () => {
        await older.promise;
        throw new Error('older failed');
      })
      .mockRejectedValueOnce(new Error('later failed'));
    const first = tm.updateTagAppearance(parent, '#task/idea', { displayName: 'Idea' });
    await expect(
      tm.updateTagAppearance(parent, '#task/idea', { color: '#41ae81' }),
    ).rejects.toThrow('later failed');
    expect(settings.tagGroups[0]?.tagOverrides).toEqual({ '#task/idea': { displayName: 'Idea' } });
    older.resolve();
    await expect(first).rejects.toThrow('older failed');
    expect(settings.tagGroups).toEqual([]);
  });

  it('rolls back failed promotion and preserves a newer successful edit after an older rejection', async () => {
    const { tm, settings, save } = makeManager({ tagGroups: [] });
    const parent = expectDefined(resolveEffectiveTagGroups(settings, ['#task/idea'])[0]);
    save.mockRejectedValueOnce(new Error('failed'));
    await expect(
      tm.updateTagAppearance(parent, '#task/idea', { displayName: 'Old' }),
    ).rejects.toThrow('failed');
    expect(settings.tagGroups).toEqual([]);
    let rejectSave!: (error: Error) => void;
    save.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectSave = reject;
      }),
    );
    const first = tm.updateTagAppearance(parent, '#task/idea', { displayName: 'Old' });
    await tm.updateTagAppearance(parent, '#task/idea', { displayName: 'New' });
    rejectSave(new Error('older failed'));
    await expect(first).rejects.toThrow('older failed');
    expect(settings.tagGroups[0]?.tagOverrides).toEqual({ '#task/idea': { displayName: 'New' } });
    save.mockRejectedValueOnce(new Error('latest failed'));
    await expect(
      tm.updateTagAppearance(parent, '#task/idea', { displayName: null }),
    ).rejects.toThrow('latest failed');
    expect(settings.tagGroups[0]?.tagOverrides).toEqual({ '#task/idea': { displayName: 'New' } });
  });
});
