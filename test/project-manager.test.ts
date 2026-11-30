import { parseYaml, TFile } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarkdownFrontmatter } from '../src/markdown/readFrontmatter';
import { CreatedNoteTemplateError, NoteTemplateService } from '../src/notes/NoteTemplateService';
import { joinSerializedFrontmatter, ProjectManager } from '../src/projects/ProjectManager';
import {
  ProjectCreationError,
  projectCreationFailureNotice,
} from '../src/projects/projectCreation';
import { ProjectEditValidationError } from '../src/projects/projectEditError';
import { ProjectEditHistory } from '../src/projects/projectEditHistory';
import type { ProjectField } from '../src/projects/projectFields';
import { evaluateQuery } from '../src/query/evaluateQuery';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import type { CalendarSettings } from '../src/settings/types';
import type { TaskApplicationApi, TaskCommandResult } from '../src/tasks';
import type { TaskRef } from '../src/tasks/domain/types';
import {
  createAppWithFiles as createBaseAppWithFiles,
  expectDefined,
  flushMicrotasks,
  methodOf,
  useRealMoment,
} from './helpers';

import { installTemplater } from './support/installTemplater';

useRealMoment();

afterEach(() => {
  vi.restoreAllMocks();
});

function clone(): CalendarSettings {
  const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as CalendarSettings;
  settings.projects.propertyDefinitions = {
    'property:Budget': { type: 'number' },
    'property:Text': { type: 'text' },
    'property:List': { type: 'list' },
    'property:Flag': { type: 'checkbox' },
    'property:Date': { type: 'date' },
    'property:When': { type: 'datetime' },
    'property:Tags': { type: 'tags' },
    'property:Links': { type: 'list' },
  };
  return settings;
}

const NATIVE_PROJECT_PROPERTIES = new Map<string, string>([
  ['status', 'text'],
  ['start', 'date'],
  ['end', 'date'],
  ['Budget', 'number'],
  ['Text', 'text'],
  ['List', 'multitext'],
  ['Flag', 'checkbox'],
  ['Date', 'date'],
  ['When', 'datetime'],
  ['Tags', 'tags'],
  ['Links', 'multitext'],
]);

async function createAppWithFiles(files: Record<string, string>) {
  const app = await createBaseAppWithFiles(files);
  Object.defineProperty(app, 'metadataTypeManager', {
    configurable: true,
    value: {
      getAllProperties: () =>
        Object.fromEntries(
          [...NATIVE_PROJECT_PROPERTIES.keys()].map((name) => [name.toLocaleLowerCase(), { name }]),
        ),
      getTypeInfo: (name: string) => ({
        expected: { type: NATIVE_PROJECT_PROPERTIES.get(name) },
      }),
      getAssignedWidget: () => null,
      on: () => ({ id: 'project-property-test' }),
      offref: () => {},
    },
  });
  return app;
}

async function readFm(app: unknown, path: string): Promise<Record<string, unknown>> {
  const a = app as {
    vault: { getAbstractFileByPath(p: string): unknown; read(f: TFile): Promise<string> };
  };
  const file = a.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) throw new Error(`${path} is not a TFile`);
  const content = await a.vault.read(file);
  const m = /^---\n([\s\S]*?)\n---/.exec(content);
  const fm: Record<string, unknown> = {};
  if (m != null) {
    for (const line of expectDefined(m[1]).split('\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) fm[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return fm;
}

describe('ProjectManager.setStatus', () => {
  it('rejects a queued status id whose meaning changed before the write', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstatus: active\n---\n' });
    const settings = clone();
    const status = expectDefined(settings.projects.statuses[0]);
    const manager = new ProjectManager(app, settings, {} as never, {} as never);
    const write = manager.setStatus('P.md', status.id);
    status.name = 'Replacement';
    await expect(write).rejects.toThrow(/status.*changed/iu);
    expect((await readFm(app, 'P.md'))['status']).toBe('active');
  });
  it('rejects a target definition changed before a captured status reaches the manager', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstatus: active\n---\n' });
    const settings = clone();
    const status = expectDefined(settings.projects.statuses[1]);
    const name = status.name;
    status.name = 'Replacement';
    const manager = new ProjectManager(app, settings, {} as never, {} as never);
    await expect(manager.setStatus('P.md', status.id, undefined, { name })).rejects.toThrow(
      'Project status changed in settings. Choose it again.',
    );
    expect((await readFm(app, 'P.md'))['status']).toBe('active');
  });

  it('does not bind an explicitly captured missing target to a newly created definition', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstatus: active\n---\n' });
    const settings = clone();
    const status = expectDefined(settings.projects.statuses.splice(1, 1)[0]);
    const capturedTarget = {
      name: settings.projects.statuses.find(({ id }) => id === status.id)?.name,
    };
    settings.projects.statuses.push({ ...status });
    const manager = new ProjectManager(app, settings, {} as never, {} as never);
    await expect(manager.setStatus('P.md', status.id, undefined, capturedTarget)).rejects.toThrow(
      'Project status changed in settings. Choose it again.',
    );
    expect((await readFm(app, 'P.md'))['status']).toBe('active');
  });

  it.each([
    {
      source: 'Status: active\nother: keep',
      sourceKey: 'Status',
      previousValue: 'active',
      previousExists: true,
      expectedMarkdown: '---\nStatus: todo\nother: keep\n---\n\nProject body\n',
    },
    {
      source: 'other: keep',
      sourceKey: 'status',
      previousValue: undefined,
      previousExists: false,
      expectedMarkdown: '---\nother: keep\nstatus: todo\n---\n\nProject body\n',
    },
  ])(
    'returns the actual status receipt for $sourceKey (present: $previousExists)',
    async ({ source, sourceKey, previousValue, previousExists, expectedMarkdown }) => {
      const app = await createAppWithFiles({ 'P.md': `---\n${source}\n---\n\nProject body\n` });
      const settings = clone();
      const status = expectDefined(settings.projects.statuses[1]);
      const manager = new ProjectManager(app, settings, {} as never, {} as never);
      const result = await manager.setStatus('P.md', status.id);
      expect(result).toMatchObject({
        applied: [
          {
            path: 'P.md',
            sourceProperty: 'status',
            sourceKey,
            previousValue,
            previousExists,
            value: 'todo',
            appliedExists: true,
          },
        ],
        failed: [],
      });
      const file = expectDefined(app.vault.getFileByPath('P.md'));
      expect(await app.vault.read(file)).toBe(expectedMarkdown);
    },
  );

  it('preserves the exact process error from a status write', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstatus: active\n---\n' });
    const settings = clone();
    const manager = new ProjectManager(app, settings, {} as never, {} as never);
    const failure = new Error('disk full');
    vi.spyOn(app.vault, 'process').mockRejectedValueOnce(failure);
    await expect(
      manager.setStatus('P.md', expectDefined(settings.projects.statuses[1]).id),
    ).rejects.toBe(failure);
  });

  it('rejects missing project files and unknown statuses', async () => {
    const app = await createAppWithFiles({ 'P.md': '# Project\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await expect(pm.setStatus('Missing.md', 'status-1')).rejects.toThrow(/Project file not found/u);
    await expect(pm.setStatus('P.md', 'missing-status')).rejects.toThrow(/Unknown project status/u);
  });

  it('writes the target property status and clears sibling property markers', async () => {
    const app = await createAppWithFiles({
      'P.md': '---\nstatus: active\nother: keep\n---\n\n- [ ] a task\n',
    });
    const settings = clone();
    const doneId = expectDefined(settings.projects.statuses.find(({ name }) => name === 'done')).id;
    const pm = new ProjectManager(app, settings, {} as never, {} as never);
    await pm.setStatus('P.md', doneId);
    await flushMicrotasks();
    const fm = await readFm(app, 'P.md');
    expect(fm['status']).toBe('done');
    expect(fm['other']).toBe('keep');
  });

  it('writes one newline before a native closing delimiter without trimming YAML', () => {
    expect(joinSerializedFrontmatter('status: done', '---\n')).toBe('status: done\n---\n');
    expect(joinSerializedFrontmatter('description: |+\n  line\n\n', '\n---\n')).toBe(
      'description: |+\n  line\n\n---\n',
    );
  });

  it('atomically rejects a stale property status without changing any source', async () => {
    const app = await createAppWithFiles({
      'P.md': '---\nstatus: active\nother: keep\n---\n\n- [ ] a task\n',
    });
    const settings = clone();
    const planned = expectDefined(settings.projects.statuses.find(({ name }) => name === 'todo'));
    const done = expectDefined(settings.projects.statuses.find(({ name }) => name === 'done'));
    const file = expectDefined(app.vault.getAbstractFileByPath('P.md'));
    if (!(file instanceof TFile)) throw new Error('missing project file');
    await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      frontmatter['status'] = planned.name;
    });
    const before = await app.vault.read(file);
    const pm = new ProjectManager(app, settings, {} as never, {} as never);

    await expect(
      pm.setStatus('P.md', done.id, {
        statusId: expectDefined(settings.projects.statuses[0]).id,
        rawStatus: null,
      }),
    ).rejects.toThrow(/Status changed externally/u);

    expect(await app.vault.read(file)).toBe(before);
  });

  it('leaves note and task tags unchanged while setting the configured property', async () => {
    const app = await createAppWithFiles({
      'P.md':
        '---\ntags:\n  - project/active\n  - keepme\nstatus: active\n---\n\nProject notes #project/active here.\n- [ ] Task #task/keep\n',
    });
    const settings = clone();
    const pm = new ProjectManager(app, settings, {} as never, {} as never);
    await pm.setStatus(
      'P.md',
      expectDefined(settings.projects.statuses.find(({ name }) => name === 'done')).id,
    );
    await flushMicrotasks();
    const file = expectDefined(app.vault.getAbstractFileByPath('P.md'));
    if (!(file instanceof TFile)) throw new Error('missing project file');
    const content = await app.vault.read(file);
    expect(content).toContain('- project/active');
    expect(content).toContain('keepme');
    expect(content).toContain('Project notes #project/active here.');
    expect(content).toContain('- [ ] Task #task/keep');
    expect((await readFm(app, 'P.md'))['status']).toBe('done');
  });

  it('accepts guarded unknown and no-status snapshots when they are still current', async () => {
    const settings = clone();
    const done = expectDefined(settings.projects.statuses.find(({ name }) => name === 'done'));
    const unknownApp = await createAppWithFiles({ 'Unknown.md': '---\nstatus: mystery\n---\n' });
    const unknown = new ProjectManager(unknownApp, settings, {} as never, {} as never);
    await unknown.setStatus('Unknown.md', done.id, { statusId: null, rawStatus: 'mystery' });
    expect((await readFm(unknownApp, 'Unknown.md'))['status']).toBe('done');

    const noneApp = await createAppWithFiles({ 'None.md': '# No status\n' });
    const none = new ProjectManager(noneApp, settings, {} as never, {} as never);
    await none.setStatus('None.md', done.id, { statusId: null, rawStatus: null });
    expect((await readFm(noneApp, 'None.md'))['status']).toBe('done');
  });
});

describe('ProjectManager.setProperty', () => {
  const budget: ProjectField = {
    id: 'property:Budget',
    property: 'Budget',
    label: 'Budget',
    type: 'number',
  };

  const start: ProjectField = {
    id: 'start',
    property: 'start',
    label: 'Start',
    type: 'date',
  };

  const description: ProjectField = {
    id: 'description',
    property: 'description',
    label: 'Description',
    type: 'text',
  };

  it('writes and history-restores an exact multiline curated description', async () => {
    const app = await createAppWithFiles({ 'P.md': '# Project\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const value = 'First line\nSecond line';
    const result = await pm.applyEdits([
      { path: 'P.md', field: description, value, expectedValue: undefined },
    ]);
    const history = new ProjectEditHistory((changes) => pm.applyEdits(changes));
    history.record(result);

    expect(result.applied[0]).toMatchObject({
      sourceProperty: 'description',
      previousExists: false,
      appliedExists: true,
      value,
    });
    await history.undo();
    expect((await readFm(app, 'P.md'))['description']).toBeUndefined();
    await history.redo();
    const file = expectDefined(app.vault.getAbstractFileByPath('P.md'));
    if (!(file instanceof TFile)) throw new Error('missing project file');
    expect(app.metadataCache.getFileCache(file)?.frontmatter?.['description']).toBe(value);
  });

  it('rejects description writes when another curated source already owns that property', async () => {
    const app = await createAppWithFiles({ 'P.md': '# Project\n' });
    const settings = clone();
    settings.projects.startProperty = 'Description';
    const pm = new ProjectManager(app, settings, {} as never, {} as never);

    await expect(pm.setProperty('P.md', description, 'text', undefined)).rejects.toThrow(
      /configured project field/u,
    );
  });

  it('keeps curated description text authoritative when the native registry reports number', async () => {
    NATIVE_PROJECT_PROPERTIES.set('description', 'number');
    try {
      const app = await createAppWithFiles({
        'P.md': '---\ndescription: Existing\n---\n',
      });
      const pm = new ProjectManager(app, clone(), {} as never, {} as never);

      await pm.setProperty('P.md', description, 'Changed', 'Existing');
      expect((await readFm(app, 'P.md'))['description']).toBe('Changed');
    } finally {
      NATIVE_PROJECT_PROPERTIES.delete('description');
    }
  });

  it('creates an absent curated date from an undefined snapshot', async () => {
    const app = await createAppWithFiles({ 'P.md': '# Project\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await pm.setProperty('P.md', start, '2026-09-09', undefined);

    expect((await readFm(app, 'P.md'))['start']).toBe('2026-09-09');
  });

  it('rejects an absent-date write when an external value appeared', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstart: 2026-09-08\n---\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await expect(pm.setProperty('P.md', start, '2026-09-09', undefined)).rejects.toThrow(
      /changed externally/u,
    );
    expect((await readFm(app, 'P.md'))['start']).toBe('2026-09-08');
  });

  it('writes through the current case-insensitive property key and preserves unrelated fields', async () => {
    const app = await createAppWithFiles({
      'P.md': '---\nBUDGET: 12\nother: keep\n---\n',
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await pm.setProperty('P.md', budget, 20, 12);
    await flushMicrotasks();

    const fm = await readFm(app, 'P.md');
    expect(fm['BUDGET']).toBe('20');
    expect(fm['Budget']).toBeUndefined();
    expect(fm['other']).toBe('keep');
  });

  it('rejects a forged number field when the current configured type is text', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nBudget: old\n---\n' });
    const settings = clone();
    settings.projects.propertyDefinitions['property:Budget'] = { type: 'text' };
    const pm = new ProjectManager(app, settings, {} as never, {} as never);

    await expect(pm.setProperty('P.md', budget, 20, 'old')).rejects.toThrow(
      /configured project field/u,
    );
    expect((await readFm(app, 'P.md'))['Budget']).toBe('old');
  });

  it('accepts a current configured definition whose key differs only by case', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nBUDGET: 12\n---\n' });
    const settings = clone();
    delete settings.projects.propertyDefinitions['property:Budget'];
    settings.projects.propertyDefinitions['property:budget'] = { type: 'number' };
    const pm = new ProjectManager(app, settings, {} as never, {} as never);

    await pm.setProperty('P.md', budget, 20, 12);

    expect((await readFm(app, 'P.md'))['BUDGET']).toBe('20');
  });

  it('rejects a configured custom field rebound to the curated status source', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstatus: active\n---\n' });
    const settings = clone();
    settings.projects.propertyDefinitions['property:STATUS'] = { type: 'text' };
    const pm = new ProjectManager(app, settings, {} as never, {} as never);
    const forged: ProjectField = {
      id: 'property:STATUS',
      property: 'STATUS',
      label: 'Status raw',
      type: 'text',
    };

    await expect(pm.setProperty('P.md', forged, 'done', 'active')).rejects.toThrow(
      /configured project field/u,
    );
    expect((await readFm(app, 'P.md'))['status']).toBe('active');
  });

  it('removes only the edited property when clearing it', async () => {
    const app = await createAppWithFiles({
      'P.md': '---\nBudget: 12\nother: keep\n---\n',
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await pm.setProperty('P.md', budget, null, 12);
    await flushMicrotasks();

    const fm = await readFm(app, 'P.md');
    expect(fm['Budget']).toBeUndefined();
    expect(fm['other']).toBe('keep');
  });

  it('rejects a stale expected value without overwriting the external edit', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nBudget: 30\n---\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await expect(pm.setProperty('P.md', budget, 20, 12)).rejects.toThrow(/changed externally/u);

    const fm = await readFm(app, 'P.md');
    expect(fm['Budget']).toBe('30');
  });

  it('checks a start update against the latest end value', async () => {
    const app = await createAppWithFiles({
      'P.md': '---\nstart: 2026-09-01\nend: 2026-09-20\n---\n',
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    await expect(pm.setProperty('P.md', start, '2026-09-25', '2026-09-01')).rejects.toThrow(
      /Start date must be on or before end date/u,
    );
  });

  it('checks an end update against the latest start value', async () => {
    const app = await createAppWithFiles({
      'P.md': '---\nstart: 2026-09-10\nend: 2026-09-20\n---\n',
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const end: ProjectField = {
      id: 'end',
      property: 'end',
      label: 'End',
      type: 'date',
    };

    const write = pm.setProperty('P.md', end, '2026-09-05', '2026-09-20');

    await expect(write).rejects.toThrow(/End date must be on or after start date/u);
    await expect(write).rejects.toBeInstanceOf(ProjectEditValidationError);
    expect((await readFm(app, 'P.md'))['end']).toBe('2026-09-20');
  });

  it('rejects invalid values, missing files and generic writes to semantic properties', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nstatus: active\n---\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const statusAlias: ProjectField = {
      id: 'property:STATUS',
      property: 'STATUS',
      label: 'Status raw',
      type: 'text',
    };

    await expect(pm.setProperty('P.md', budget, Number.NaN, undefined)).rejects.toThrow(
      /finite number/u,
    );
    await expect(pm.setProperty('Missing.md', budget, 1, undefined)).rejects.toThrow(
      /Project file not found/u,
    );
    await expect(pm.setProperty('P.md', statusAlias, 'done', 'active')).rejects.toThrow(
      /configured project field/u,
    );
  });

  it.each([
    [{ id: 'property:Text', property: 'Text', label: 'Text', type: 'text' }, 4, /string/u],
    [
      { id: 'property:List', property: 'List', label: 'List', type: 'list' },
      ['ok', false],
      /text or numbers/u,
    ],
    [{ id: 'property:Flag', property: 'Flag', label: 'Flag', type: 'checkbox' }, 'yes', /boolean/u],
    [{ id: 'property:Date', property: 'Date', label: 'Date', type: 'date' }, '2026-02-30', /date/u],
    [
      { id: 'property:When', property: 'When', label: 'When', type: 'datetime' },
      '2026-09-01',
      /date and time/u,
    ],
    [{ id: 'property:Tags', property: 'Tags', label: 'Tags', type: 'tags' }, '#one', /strings/u],
  ] as const)('validates %s values before writing', async (field, value, message) => {
    const app = await createAppWithFiles({ 'P.md': '# Project\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);

    await expect(pm.setProperty('P.md', field, value, undefined)).rejects.toThrow(message);
  });

  it('preserves supported numeric and text list scalars without coercion', async () => {
    const app = await createAppWithFiles({ 'P.md': '# Project\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const field: ProjectField = {
      id: 'property:Links',
      property: 'Links',
      label: 'Links',
      type: 'list',
    };

    await pm.setProperty('P.md', field, [7, '[[Related note]]'], undefined);

    const file = (
      app as never as { vault: { getAbstractFileByPath(p: string): TFile } }
    ).vault.getAbstractFileByPath('P.md');
    const cache = (
      app as never as {
        metadataCache: { getFileCache(f: TFile): { frontmatter?: Record<string, unknown> } | null };
      }
    ).metadataCache.getFileCache(file);
    expect(cache?.frontmatter?.['Links']).toEqual([7, '[[Related note]]']);
  });

  it('propagates the original single-cell write failure to the presentation boundary', async () => {
    const app = await createAppWithFiles({ 'P.md': '---\nBudget: 12\n---\n' });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const cause = new Error('injected disk failure');
    vi.spyOn(app.vault, 'process').mockRejectedValueOnce(cause);

    await expect(pm.setProperty('P.md', budget, 20, 12)).rejects.toBe(cause);
  });
});

function taskApi(
  result: TaskCommandResult,
): TaskApplicationApi & { execute: ReturnType<typeof vi.fn> } {
  return {
    queries: {} as never,
    execute: vi.fn().mockResolvedValue(result),
  };
}

describe('ProjectManager.moveTaskToProject', () => {
  const ref: TaskRef = { filePath: 'Daily/2026-07-01.md', line: 0, revision: 'revision' };
  const ok: TaskCommandResult = {
    type: 'ok',
    changed: true,
    outcome: { type: 'task', task: {} as never },
  };

  it('delegates append-mode relocation to the shared semantic API', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    settings.projects.taskInsertionMode = 'append';
    const tasks = taskApi(ok);
    const pm = new ProjectManager(app, settings, {} as never, tasks);

    const result = await pm.moveTaskToProject(ref, 'Projects/Redesign.md');

    expect(result).toBe(ok);
    expect(methodOf(tasks, 'execute')).toHaveBeenCalledOnce();
    expect(methodOf(tasks, 'execute')).toHaveBeenCalledWith({
      type: 'move',
      ref,
      destination: { filePath: 'Projects/Redesign.md', insertion: { type: 'append' } },
    });
  });

  it('delegates prepend-mode relocation to the shared semantic API', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    settings.projects.taskInsertionMode = 'prepend';
    const tasks = taskApi(ok);
    const pm = new ProjectManager(app, settings, {} as never, tasks);

    await pm.moveTaskToProject(ref, 'Projects/Redesign.md');

    expect(methodOf(tasks, 'execute')).toHaveBeenCalledWith({
      type: 'move',
      ref,
      destination: { filePath: 'Projects/Redesign.md', insertion: { type: 'prepend' } },
    });
  });

  it('translates the section insertion setting without writing Markdown itself', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    settings.projects.taskInsertionMode = 'section';
    settings.projects.taskInsertionSection = '## Tasks';
    const tasks = taskApi(ok);
    const pm = new ProjectManager(app, settings, {} as never, tasks);

    await pm.moveTaskToProject(ref, 'Projects/P.md');

    expect(methodOf(tasks, 'execute')).toHaveBeenCalledWith({
      type: 'move',
      ref,
      destination: {
        filePath: 'Projects/P.md',
        insertion: { type: 'section', heading: '## Tasks', position: 'top' },
      },
    });
  });

  it("runs the move on the caller's task API with the project insertion setting", async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    settings.projects.taskInsertionMode = 'append';
    const own = taskApi(ok);
    const caller = taskApi(ok);
    const pm = new ProjectManager(app, settings, {} as never, own);

    const result = await pm.moveTaskToProject(ref, 'Projects/P.md', caller);

    expect(result).toBe(ok);
    expect(methodOf(own, 'execute')).not.toHaveBeenCalled();
    expect(methodOf(caller, 'execute')).toHaveBeenCalledExactlyOnceWith({
      type: 'move',
      ref,
      destination: { filePath: 'Projects/P.md', insertion: { type: 'append' } },
    });
  });

  it('returns partial unchanged so presentation can offer recovery without retrying', async () => {
    const app = await createAppWithFiles({});
    const partial: TaskCommandResult = {
      type: 'partial',
      operation: 'move',
      recovery: {
        source: ref,
        targetPath: 'Projects/P.md',
        copiedTask: {} as never,
        state: 'target-copied-source-remains',
        cause: 'io-error',
      },
    };
    const tasks = taskApi(partial);
    const pm = new ProjectManager(app, clone(), {} as never, tasks);

    const result = await pm.moveTaskToProject(ref, 'Projects/P.md');

    expect(result).toBe(partial);
    expect(methodOf(tasks, 'execute')).toHaveBeenCalledOnce();
  });
});

describe('ProjectManager.create', () => {
  it('adds the configured membership tag to a template-free project', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    settings.projects.membershipQuery = '#client/Проект';
    const manager = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);

    const file = expectDefined(await manager.create('New'));
    expect(parseMarkdownFrontmatter(await app.vault.read(file))).toMatchObject({
      value: { tags: ['client/Проект'], status: 'wip' },
    });
    expect(await app.vault.read(file)).toContain('# Tasks');
  });

  it('uses an ignored project template after Templater has finished rendering', async () => {
    const app = await createAppWithFiles({ 'templates/project.md': '<% "---" %>' });
    const settings = clone();
    settings.projects.templatePath = 'templates/project.md';
    settings.projects.membershipQuery = '#project';
    settings.taskIgnoreQuery = 'templates/';
    const templater = installTemplater(
      app,
      async () => '---\ntags: [project]\n---\n# Tasks\n- [ ] Keep\n',
    );
    const manager = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);

    const file = expectDefined(await manager.create('Rendered'));
    expect(templater.parse).toHaveBeenCalledOnce();
    expect(templater.finish).toHaveBeenCalledOnce();
    expect(parseMarkdownFrontmatter(await app.vault.read(file))).toMatchObject({
      value: { tags: ['project'], status: 'wip' },
    });
    expect(await app.vault.read(file)).toContain('# Tasks\n- [ ] Keep\n');
  });

  it.each([false, true])(
    'blocks duplicate creation after a lost vault acknowledgement (executable: %s)',
    async (executable) => {
      const app = await createAppWithFiles({
        'templates/project.md': executable ? '<% "---" %>' : '# Project',
      });
      if (executable) installTemplater(app);
      const settings = clone();
      settings.projects.templatePath = 'templates/project.md';
      const manager = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);
      const create = app.vault.create.bind(app.vault);
      vi.spyOn(app.vault, 'create').mockImplementationOnce(async (path, contents) => {
        await create(path, contents);
        throw new Error('lost acknowledgement');
      });
      const error: unknown = await manager
        .create('Acknowledgement')
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(ProjectCreationError);
      expect(error).toMatchObject({
        phase: 'verification',
        createdPath: 'projects/Acknowledgement.md',
      });
      expect(projectCreationFailureNotice(error)).toContain(
        'Check projects/Acknowledgement.md before creating another project.',
      );
      expect(app.vault.getFileByPath('projects/Acknowledgement.md')).toBeInstanceOf(TFile);
    },
  );

  it('reports a disabled Templater before creating a note from an executable project template', async () => {
    const app = await createAppWithFiles({ 'templates/project.md': '<% "---" %>' });
    const settings = clone();
    settings.projects.templatePath = 'templates/project.md';
    const manager = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);

    await expect(manager.create('Missing plugin')).rejects.toThrow(/Templater/u);
    expect(app.vault.getFileByPath('projects/Missing plugin.md')).toBeNull();
  });

  it('uses ready-to-use project defaults and writes the complete no-template skeleton', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    const pm = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);

    const file = expectDefined(await pm.create('My Project'));

    expect(file.path).toBe('projects/My Project.md');
    expect(await app.vault.cachedRead(file)).toBe('---\nstatus: wip\n---\n# Tasks\n');
    expect(settings.projects).toMatchObject({
      membershipQuery: 'projects/',
      createFolder: 'projects',
      statusProperty: 'status',
      defaultStatusId: 'status-3',
      taskInsertionMode: 'section',
      taskInsertionSection: '# Tasks',
      taskInsertionSectionPosition: 'top',
      statuses: [
        { id: 'status-1', name: 'inbox', color: '#d99345', display: 'badge', onLeftPanel: false },
        { id: 'status-2', name: 'todo', color: '#d96c75', display: 'badge', onLeftPanel: false },
        { id: 'status-3', name: 'wip', color: '#6b9cdb', display: 'badge', onLeftPanel: true },
        { id: 'status-4', name: 'done', color: '#77ad7b', display: 'badge', onLeftPanel: false },
      ],
    });
  });

  it('reuses a differently-cased existing project folder and remains a default member', async () => {
    const app = await createAppWithFiles({ 'Projects/Existing.md': '# Existing\n' });
    const settings = clone();
    const createFolder = vi.spyOn(app.vault, 'createFolder');
    const pm = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);

    const file = expectDefined(await pm.create('Case compatible'));

    expect(file.path).toBe('Projects/Case compatible.md');
    expect(createFolder).not.toHaveBeenCalledWith('projects');
    expect(evaluateQuery(settings.projects.membershipQuery, file.path, [], { status: 'wip' })).toBe(
      true,
    );
  });

  it('builds a path under createFolder and applies the default status', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    const noteTemplates = new NoteTemplateService(app);
    const pm = new ProjectManager(app, settings, noteTemplates, {} as never);
    const file = await pm.create('My Project');
    await flushMicrotasks();
    expect(file).not.toBeNull();
    expect(expectDefined(file).path).toBe('projects/My Project.md');
    const fm = await readFm(app, 'projects/My Project.md');
    expect(fm['status']).toBe('wip');
    expect(settings.projects.statuses.find(({ name }) => name === fm['status'])?.onLeftPanel).toBe(
      true,
    );
  });

  it('never opens the created note', async () => {
    const app = await createAppWithFiles({});
    const getLeaf = vi.spyOn(app.workspace, 'getLeaf');
    const pm = new ProjectManager(app, clone(), new NoteTemplateService(app), {} as never);

    const file = expectDefined(await pm.create('Quiet project'));

    expect(file.path).toBe('projects/Quiet project.md');
    // Opening in `create` makes an open failure after the note exists look like a failed create.
    expect(getLeaf).not.toHaveBeenCalled();
  });

  it('dedupes the path when a note already exists', async () => {
    const app = await createAppWithFiles({ 'Projects/Dup.md': '# existing\n' });
    const settings = clone();
    const noteTemplates = new NoteTemplateService(app);
    const pm = new ProjectManager(app, settings, noteTemplates, {} as never);
    const file = await pm.create('Dup');
    expect(expectDefined(file).path).toBe('Projects/Dup 2.md');
  });

  it('returns null for an empty name', async () => {
    const app = await createAppWithFiles({});
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    expect(await pm.create('   ')).toBeNull();
  });

  it('waits for template completion before overriding status and stays in the background', async () => {
    const app = await createAppWithFiles({
      'Projects/Template target.md': '---\nstatus: planned\n---\n',
    });
    const settings = clone();
    const done = expectDefined(settings.projects.statuses.find(({ name }) => name === 'done'));
    const file = expectDefined(app.vault.getAbstractFileByPath('Projects/Template target.md'));
    if (!(file instanceof TFile)) throw new Error('missing project file');
    let finishTemplate: ((file: TFile) => void) | undefined;
    const resolver = {
      createNoteFromTemplate: vi.fn(
        () =>
          new Promise<TFile>((resolve) => {
            finishTemplate = resolve;
          }),
      ),
    };
    const openFile = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(app.workspace, 'getLeaf').mockReturnValue({ openFile } as never);
    const pm = new ProjectManager(app, settings, resolver, {} as never);

    const creating = pm.create('Template target', { statusId: done.id });
    await flushMicrotasks();
    expect((await readFm(app, file.path))['status']).toBe('planned');
    expect(openFile).not.toHaveBeenCalled();

    finishTemplate?.(file);
    await expect(creating).resolves.toBe(file);
    expect((await readFm(app, file.path))['status']).toBe(done.name);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('reports the owned path and requested status when the post-create status write fails', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    const done = expectDefined(settings.projects.statuses.find(({ name }) => name === 'done'));
    const noteTemplates = new NoteTemplateService(app);
    const pm = new ProjectManager(app, settings, noteTemplates, {} as never);
    vi.spyOn(pm, 'setStatus').mockRejectedValueOnce(new Error('disk full'));

    const error = await pm
      .create('Owned project', { statusId: done.id })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ProjectCreationError);
    if (!(error instanceof ProjectCreationError)) throw new Error('expected project failure');
    expect(error.createdPath).toBe('projects/Owned project.md');
    expect(error.phase).toBe('status');
    expect(error.statusId).toBe(done.id);
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).message).toBe('disk full');
    expect(app.vault.getAbstractFileByPath('projects/Owned project.md')).toBeInstanceOf(TFile);
  });

  it('translates resolver-owned template failure without attempting status or open', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    const templateCause = new Error('Templater stopped');
    const resolver = {
      createNoteFromTemplate: vi
        .fn()
        .mockRejectedValue(
          new CreatedNoteTemplateError('Projects/Owned template.md', templateCause),
        ),
    };
    const openFile = vi.fn();
    vi.spyOn(app.workspace, 'getLeaf').mockReturnValue({ openFile } as never);
    const pm = new ProjectManager(app, settings, resolver, {} as never);
    const setStatus = vi.spyOn(pm, 'setStatus');

    const error = await pm.create('Owned template').catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ProjectCreationError);
    if (!(error instanceof ProjectCreationError)) throw new Error('expected project failure');
    expect(error.createdPath).toBe('Projects/Owned template.md');
    expect(error.phase).toBe('template');
    expect(error.cause).toBe(templateCause);
    expect(setStatus).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('validates an explicit status and writable status property before creating a note', async () => {
    const app = await createAppWithFiles({});
    const settings = clone();
    const create = vi.spyOn(app.vault, 'create');
    const pm = new ProjectManager(app, settings, new NoteTemplateService(app), {} as never);

    await expect(pm.create('Invalid', { statusId: 'missing' })).rejects.toThrow(
      /Unknown project status/u,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('does not swallow folder creation failure unless the concurrent result is a folder', async () => {
    const app = await createAppWithFiles({ 'Collision.md': '# file\n' });
    const settings = clone();
    const collision = expectDefined(app.vault.getAbstractFileByPath('Collision.md'));
    const originalLookup = app.vault.getAbstractFileByPath.bind(app.vault);
    let projectFolderLookups = 0;
    vi.spyOn(app.vault, 'getAbstractFileByPath').mockImplementation((path) => {
      if (path !== 'Projects') return originalLookup(path);
      projectFolderLookups++;
      return projectFolderLookups === 1 ? null : collision;
    });
    const folderFailure = new Error('permission denied');
    vi.spyOn(app.vault, 'createFolder').mockRejectedValue(folderFailure);
    const createNoteFromTemplate = vi.fn();
    const pm = new ProjectManager(app, settings, { createNoteFromTemplate }, {} as never);

    await expect(pm.create('Blocked')).rejects.toBe(folderFailure);
    expect(createNoteFromTemplate).not.toHaveBeenCalled();
  });
});

describe('ProjectManager timed Timeline receipts', () => {
  const start: ProjectField = { id: 'start', property: 'start', label: 'Start', type: 'date' };
  const end: ProjectField = { id: 'end', property: 'end', label: 'End', type: 'date' };
  const timestamp = '2026-09-03T09:30:15.12';
  async function metadata(app: Awaited<ReturnType<typeof createAppWithFiles>>) {
    const file = app.vault.getAbstractFileByPath('P.md');
    if (!(file instanceof TFile)) throw new Error('Missing test project');
    const block = expectDefined(/^---\n([\s\S]*?)\n---/u.exec(await app.vault.read(file)));
    return parseYaml(expectDefined(block[1])) as Record<string, unknown>;
  }

  it.each([undefined, null, ''])(
    'creates a timed End and restores exact missing/empty %s evidence through receipts',
    async (empty) => {
      const presentSuffix = empty === null ? 'end: null\n' : 'end: ""\n';
      const suffix = empty === undefined ? '' : presentSuffix;
      const app = await createAppWithFiles({
        'P.md': `---\nstatus: active\nstart: ${timestamp}\n${suffix}---\n`,
      });
      const pm = new ProjectManager(app, clone(), {} as never, {} as never);
      const result = await pm.applyEdits([
        {
          path: 'P.md',
          field: start,
          value: timestamp,
          expectedValue: timestamp,
          expectedExists: true,
          sourceProperty: 'start',
          sourceKey: 'start',
          restoreSourceValue: true,
          valueExists: true,
        },
        {
          path: 'P.md',
          field: end,
          value: '2026-09-07T09:30:15.12',
          expectedValue: empty,
          expectedExists: empty !== undefined,
          sourceProperty: 'end',
          sourceKey: 'end',
        },
      ]);
      expect(result.failed).toEqual([]);
      const history = new ProjectEditHistory((changes) => pm.applyEdits(changes));
      history.record(result);
      expect((await history.undo()).failed).toEqual([]);
      expect(await metadata(app)).toEqual({
        status: 'active',
        start: timestamp,
        ...(empty === undefined ? {} : { end: empty }),
      });
      expect((await history.redo()).failed).toEqual([]);
      expect(await metadata(app)).toEqual({
        status: 'active',
        start: timestamp,
        end: '2026-09-07T09:30:15.12',
      });
    },
  );

  it.each(['2026-09-03T09:30:15.12Z', '2026-09-03T09:30+02:00'])(
    'accepts curated offset %s but preserves custom date validation',
    async (value) => {
      const app = await createAppWithFiles({ 'P.md': '# Project\n' });
      const pm = new ProjectManager(app, clone(), {} as never, {} as never);
      await pm.setProperty('P.md', start, value, undefined);
      expect((await metadata(app))['start']).toBe(value);
      await expect(
        pm.setProperty(
          'P.md',
          { id: 'property:Date', property: 'Date', label: 'Date', type: 'date' },
          value,
          undefined,
        ),
      ).rejects.toThrow(/date/u);
    },
  );

  it('rejects reversed timed assignments before any source write', async () => {
    const app = await createAppWithFiles({
      'P.md': `---\nstart: ${timestamp}\nend: 2026-09-03T18:00\n---\n`,
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const process = vi.spyOn(app.vault, 'process');
    await expect(
      pm.applyEdits([
        { path: 'P.md', field: end, value: '2026-09-03T08:00', expectedValue: '2026-09-03T18:00' },
      ]),
    ).rejects.toThrow(/on or after/u);
    expect(process).not.toHaveBeenCalled();
    expect((await metadata(app))['end']).toBe('2026-09-03T18:00');
  });

  it('rechecks timed ordering against an unguarded counterpart inside the transaction', async () => {
    const app = await createAppWithFiles({
      'P.md': `---\nstart: ${timestamp}\nend: 2026-09-03T18:00\n---\n`,
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const original = app.vault.process.bind(app.vault);
    vi.spyOn(app.vault, 'process').mockImplementationOnce(async (file, callback, options) => {
      await original(file, (source) => source.replace(timestamp, '2026-09-03T17:00'));
      return original(file, callback, options);
    });
    const result = await pm.applyEdits([
      { path: 'P.md', field: end, value: '2026-09-03T12:00', expectedValue: '2026-09-03T18:00' },
    ]);
    expect(result.applied).toEqual([]);
    expect(result.failed[0]?.message).toMatch(/on or after/u);
    expect(await metadata(app)).toEqual({ start: '2026-09-03T17:00', end: '2026-09-03T18:00' });
  });

  it('rejects a clock-only companion race inside Vault.process', async () => {
    const app = await createAppWithFiles({ 'P.md': `---\nstart: ${timestamp}\n---\n` });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    const original = app.vault.process.bind(app.vault);
    vi.spyOn(app.vault, 'process').mockImplementationOnce(async (file, callback, options) => {
      await original(file, (source) => source.replace(timestamp, '2026-09-03T10:30:15.12'));
      return original(file, callback, options);
    });
    const result = await pm.applyEdits([
      {
        path: 'P.md',
        field: start,
        value: timestamp,
        expectedValue: timestamp,
        expectedExists: true,
        sourceProperty: 'start',
        sourceKey: 'start',
        restoreSourceValue: true,
        valueExists: true,
      },
      {
        path: 'P.md',
        field: end,
        value: '2026-09-07T09:30:15.12',
        expectedValue: undefined,
        expectedExists: false,
        sourceProperty: 'end',
        sourceKey: 'end',
      },
    ]);
    expect(result.applied).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(await metadata(app)).toEqual({ start: '2026-09-03T10:30:15.12' });
  });

  it.each([
    ['broken', '2026-09-03'],
    ['2026-09-03T18:00', '2026-09-03T09:00'],
  ])('preserves unrelated edit behavior with existing %s / %s', async (startValue, endValue) => {
    const app = await createAppWithFiles({
      'P.md': `---\nstart: ${startValue}\nend: ${endValue}\n---\n`,
    });
    const pm = new ProjectManager(app, clone(), {} as never, {} as never);
    await pm.setProperty(
      'P.md',
      { id: 'property:Budget', property: 'Budget', label: 'Budget', type: 'number' },
      12,
      undefined,
    );
    expect(await metadata(app)).toEqual({ start: startValue, end: endValue, Budget: 12 });
  });
});
