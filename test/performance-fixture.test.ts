import { describe, expect, it, vi } from 'vitest';
import { TaskIndex } from '../src/tasks/infrastructure/TaskIndex';
import { createFixture, FIXTURE_FOLDER } from '../tooling/performance/fixture.mts';
import { assertProseSources } from '../tooling/performance/native-helpers';
import { verifyInspectorWrite } from '../tooling/performance/native-inspector';
import { indexScenarios, queryScenarios } from '../tooling/performance/native-scenarios';
import type { Host } from '../tooling/performance/native-types';
import { parseOptions } from '../tooling/performance/options';
import { fixtureScenarioProblem, scenarioIds } from '../tooling/performance/types';
import {
  canonicalStatusCatalog,
  createAppWithFiles,
  expectDefined,
  seedTaskCache,
} from './helpers';
import { CONCENTRATED_NOTE_AUDIT_TIMEOUT_MS } from './support/timeouts';

describe('performance corpus', () => {
  it('requires exactly one added line and preserves all other text', () => {
    const note = '- [ ] Root\n  - [ ] Existing\n';
    const line = '  - [ ] New entry\n';
    verifyInspectorWrite(note, note + line, 'New entry');
    for (const result of [note, note + line + line, `${note + line}other`, line]) {
      expect(() => {
        verifyInspectorWrite(note, result, 'New entry');
      }).toThrow();
    }
  });
  it('profiles all stages of inspector entry and rejects incomplete workloads', () => {
    const { fixture } = parseOptions(['--fixture', 'inspector']);
    const sample = createFixture('2026-12-29', fixture);
    expect(sample).toMatchObject({ nodes: 6099, roots: 4000, maxChildrenPerRoot: 100 });
    const note = expectDefined(sample.files[`${FIXTURE_FOLDER}/projects/Project-000.md`]);
    expect(note.match(/Inspector comment \d+/gu)).toHaveLength(99);
    const expectedScenarios = scenarioIds(fixture, false);
    expect(expectedScenarios).toHaveLength(13);
    for (const size of ['short', 'long'])
      for (const kind of ['subtask', 'comment']) {
        const prefix = `ui.inspector.${size}.${kind}`;
        for (const phase of ['row', 'paint', 'confirmed'])
          expect(expectedScenarios).toContain(`${prefix}.${phase}`);
      }
    const identity = { fixtureKind: fixture, startupOnly: false };
    expect(fixtureScenarioProblem({ identity, expectedScenarios })).toBeUndefined();
    expect(
      fixtureScenarioProblem({ identity, expectedScenarios: expectedScenarios.slice(0, -1) }),
    ).toBeDefined();
    for (const mode of ['--startup', '--api', '--command-mode'])
      expect(() => parseOptions(['--fixture', 'inspector', mode])).toThrow();
  });
  it('rejects missing or task-bearing prose sources even with matching root totals', async () => {
    const plain = `${FIXTURE_FOLDER}/notes/plain.md`,
      task = `${FIXTURE_FOLDER}/notes/task.md`;
    const app = await createAppWithFiles({ [plain]: 'Text', [task]: '- [ ] X' });
    const index = new TaskIndex(app, { statusCatalog: canonicalStatusCatalog() });
    try {
      await index.initialize();
      const sources = index.projectSources();
      const sizes = { [plain]: { characters: 4, bytes: 4 } };
      expect(() => {
        assertProseSources(sources, sizes);
      }).not.toThrow();
      expect(() => {
        assertProseSources(sources, { [task]: { characters: 7, bytes: 7 } });
      }).toThrow(/task.md/u);
      await index.refreshSourceExclusion((s) => s.filePath === plain);
      expect(() => {
        assertProseSources(sources, sizes);
      }).toThrow(/plain.md/u);
    } finally {
      index.destroy();
    }
  });
  it('includes eligible notes without tasks in sparse startup only', () => {
    const { fixture } = parseOptions(['--fixture', 'sparse', '--startup']);
    const sample = createFixture('2026-12-21', fixture);
    const notes = Object.keys(sample.files).filter((p) => p.startsWith(`${FIXTURE_FOLDER}/notes/`));
    expect(notes).toHaveLength(2048);
    expect(notes.every((p) => sample.rootsPerFile[p] === 0)).toBe(true);
    expect(sample).toMatchObject({ roots: 4000, nodes: 6000 });
    const identity = { fixtureKind: fixture, startupOnly: true };
    const expectedScenarios = ['startup.index'];
    expect(fixtureScenarioProblem({ identity, expectedScenarios })).toBeUndefined();
    expect(
      fixtureScenarioProblem({
        identity: { ...identity, startupOnly: false },
        expectedScenarios: scenarioIds(fixture, false),
      }),
    ).toBeDefined();
    expect(() => parseOptions(['--fixture', 'sparse'])).toThrow(/startup/u);
  });
  it('profiles a long chain alongside independent branches with four-way joins', () => {
    const { fixture } = parseOptions(['--fixture', 'canvas']);
    const sample = createFixture('2026-12-15', fixture);
    const markdown = Object.values(sample.files).join('\n');
    expect(markdown).toContain('🆔 profile-1999 ⛔ profile-1998');
    expect(markdown).toContain(
      '🆔 profile-2009 ⛔ profile-2005, profile-2006, profile-2007, profile-2008',
    );
    expect(markdown.match(/⛔/gu)).toHaveLength(3799);
    expect(scenarioIds(fixture, false)).toEqual([
      'startup.index',
      'ui.canvas.open',
      'ui.canvas.fit',
      'ui.canvas.focus',
      'ui.canvas.pan',
      'ui.canvas.zoom',
    ]);
  });
  it.each(['--startup', '--api', '--command-mode', '--command-stress'])(
    'keeps Canvas runs separate from %s',
    (flag) => {
      expect(() => parseOptions(['--fixture', 'canvas', flag])).toThrow(
        /Canvas measures|Command profile requires/u,
      );
    },
  );
  async function runConcentratedNoteFixtureAudit() {
    const fixture = createFixture('2026-11-07', 'single-note');
    expect(fixture).toEqual(createFixture('2026-11-07', 'single-note'));
    expect(fixture).toMatchObject({ roots: 4000, nodes: 6000, maxRootsPerFile: 4000 });
    const dense = `${FIXTURE_FOLDER}/projects/Project-000.md`;
    expect(fixture.rootsPerFile[dense]).toBe(4000);
    expect(Object.entries(fixture.rootsPerFile).filter(([, count]) => count > 0)).toEqual([
      [dense, 4000],
    ]);
    for (const [name, size] of [
      ['target', 262144],
      ['over-target', 262145],
      ['ceiling', 4194304],
      ['over-ceiling', 4194305],
    ] as const) {
      const path = `${FIXTURE_FOLDER}/search/${name}/body.md`;
      const body = expectDefined(fixture.files[path]);
      expect(body).toHaveLength(size);
      expect(fixture.sourceSizes[path]).toEqual({
        characters: size,
        bytes: Buffer.byteLength(body, 'utf8'),
      });
      expect(body).toMatch(/^quartzneedle /u);
      expect(body).toMatch(/ amberneedle\n$/u);
      expect(body.indexOf('amberneedle')).toBeGreaterThan(size - 20);
      expect(body).not.toContain('- [');
    }
    const h = await createAppWithFiles(fixture.files);
    const index = new TaskIndex(h, {
      statusCatalog: canonicalStatusCatalog(),
      excludeSource: (s) => s.filePath.endsWith('/archive.md'),
    });
    try {
      await index.initialize();
      expect(index.list()).toHaveLength(4000);
      expect(index.listNodes()).toHaveLength(6000);
      expect(index.list().every((task) => task.ref.filePath === dense)).toBe(true);
      expect(index.list().filter((task) => task.title === 'Duplicate profile root')).toHaveLength(
        2,
      );
    } finally {
      index.destroy();
    }
  }
  it(
    'concentrates the unchanged population and records exact whole-source search sizes',
    runConcentratedNoteFixtureAudit,
    CONCENTRATED_NOTE_AUDIT_TIMEOUT_MS,
  );
  it('is reproducible and changes identity when the calendar anchor changes', () => {
    const fixture = createFixture('2026-10-16');
    expect(fixture).toEqual(createFixture('2026-10-16'));
    expect(fixture.digest).toBe('65e8094d27abffbb476ba5115fd03fd5e57cd4a752ebd90b49f21d647de2431d');
    expect(fixture.digest).not.toBe(createFixture('2026-10-17').digest);
    expect(() => createFixture('2026-02-31')).toThrow();
  });
  it('adds a deterministic wide root without changing files or the standard corpus', () => {
    const standard = createFixture('2026-10-16');
    const wide = createFixture('2026-10-16', 'wide-tree');
    expect(wide).toMatchObject({
      kind: 'wide-tree',
      roots: 4000,
      nodes: 6999,
      maxChildrenPerRoot: 1000,
    });
    expect(standard).toMatchObject({
      kind: 'standard',
      roots: 4000,
      nodes: 6000,
      maxChildrenPerRoot: 1,
    });
    expect(wide.largestRootBytes).toBeGreaterThanOrEqual(53000);
    expect(Object.keys(wide.files)).toEqual(Object.keys(standard.files));
    expect(wide.digest).not.toBe(standard.digest);
    expect(createFixture('2026-10-16', 'wide-tree')).toEqual(wide);
  });
  it.each(['standard', 'wide-tree'] as const)(
    'exercises real task projection, recurrence, dependencies, time and archive history (%s)',
    async (kind) => {
      const fixture = createFixture('2026-10-16', kind);
      const app = await createAppWithFiles(fixture.files);
      for (const [path, content] of Object.entries(fixture.files)) {
        seedTaskCache(
          app,
          path,
          content
            .split('\n')
            .flatMap((line, index) =>
              line.startsWith('- [') ? [{ task: ' ', parent: -1, line: index }] : [],
            ),
        );
      }
      const index = new TaskIndex(app, {
        statusCatalog: canonicalStatusCatalog(),
        excludeSource: (source) => source.filePath.endsWith('/archive.md'),
        statisticsFileKind: (path) => (path.endsWith('/archive.md') ? 'archive' : 'live'),
      });
      try {
        await index.initialize();
        const nodes = index.listNodes().map((entry) => entry.node);
        expect(index.list()).toHaveLength(4000);
        expect(nodes).toHaveLength(kind === 'standard' ? 6000 : 6999);
        Object.defineProperty(app, 'plugins', {
          configurable: true,
          value: { plugins: { 'abyss-tasks': { queries: index, taskStatistics: index } } },
        });
        const filteredFacts: Record<string, unknown> = {};
        await queryScenarios(
          app as Host,
          {
            vault: 'dev-vault-tasks',
            fixtureFolder: FIXTURE_FOLDER,
            anchor: fixture.anchor,
            fixtureKind: kind,
            expectedRoots: fixture.roots,
            expectedNodes: fixture.nodes,
            startup: false,
            viewport: '1024x768',
          },
          async (id, action) => {
            if (
              ['query.project', 'query.tag', 'query.project-tag', 'query.nodes-no-tag'].includes(id)
            )
              filteredFacts[id] = await action();
          },
        );
        expect(filteredFacts).toEqual({
          'query.project': { roots: 40 },
          'query.tag': { roots: 500 },
          'query.project-tag': { roots: 5 },
          'query.nodes-no-tag': { nodes: 0 },
        });
        expect(nodes.some((node) => node.title.startsWith('Archived '))).toBe(false);
        const root = expectDefined(index.list().find((task) => task.dependencyId === 'profile-0'));
        expect(root.subtasks).toHaveLength(kind === 'standard' ? 1 : 1000);
        const spans = nodes.filter(
          (n) => n.planning.start !== undefined && n.planning.due !== undefined,
        );
        expect(spans.length).toBeGreaterThan(100);
        expect(spans.length).toBeLessThan(400);
        expect(
          spans.every(
            (n) =>
              Date.parse(n.planning.due ?? '') - Date.parse(n.planning.start ?? '') <= 7 * 86400000,
          ),
        ).toBe(true);
        expect(nodes.filter((n) => n.planning.due === undefined).length).toBeGreaterThan(500);
        expect(nodes.filter((n) => n.recurrence !== undefined).length).toBeGreaterThan(150);
        expect(nodes.flatMap((n) => n.timeEntries).length).toBeGreaterThan(1000);
        expect(nodes.flatMap((n) => n.comments).length).toBeGreaterThan(1000);
        expect(nodes.flatMap((n) => n.dependsOn).length).toBeGreaterThan(500);
        expect(nodes.filter((n) => n.description !== undefined).length).toBeGreaterThan(1000);
        const off = index.subscribeStatistics(() => {});
        try {
          await index.whenStatisticsSettled();
          const history = index.readStatistics().files.filter((f) => f.kind === 'archive');
          expect(history.flatMap((f) => f.roots)).toHaveLength(300);
        } finally {
          off();
        }
        if (kind === 'wide-tree') {
          Object.defineProperty(app, 'plugins', {
            value: { plugins: { 'abyss-tasks': { queries: index, taskStatistics: index } } },
          });
          const modify = app.vault.modify.bind(app.vault);
          const writes: string[] = [];
          const spy = vi.spyOn(app.vault, 'modify').mockImplementation(async (file, content) => {
            writes.push(content);
            await modify(file, content);
            seedTaskCache(
              app,
              file.path,
              content
                .split('\n')
                .flatMap((line, index) =>
                  line.startsWith('- [') ? [{ task: ' ', parent: -1, line: index }] : [],
                ),
              { budget: content.includes('budget: 1001\n') ? 1001 : 1000 },
            );
          });
          const facts: Record<string, unknown> = {};
          try {
            await indexScenarios(
              app as Host,
              {
                vault: 'dev-vault-tasks',
                fixtureFolder: FIXTURE_FOLDER,
                anchor: fixture.anchor,
                fixtureKind: kind,
                expectedRoots: 4000,
                expectedNodes: 6999,
                startup: false,
                viewport: '1024x768',
              },
              async (id, action) => {
                facts[id] = await action();
              },
            );
            const last = expectDefined(
              index
                .listNodes()
                .find(
                  (entry) =>
                    entry.node.title.startsWith('Wide child 999 ') &&
                    entry.node.title.endsWith(' edited'),
                ),
            );
            expect(last.root.dependencyId).toBe('profile-0');
            expect(last.path).toHaveLength(1);
            expect(last.target.type).toBe('subtask');
            if (last.target.type === 'subtask')
              expect(last.target.ref.parent).toEqual({ type: 'task', ref: last.root.ref });
            expect(index.list()).toHaveLength(4000);
            expect(index.listNodes()).toHaveLength(6999);
            expect(facts['index.wide-child-edit']).toMatchObject({
              roots: 4000,
              nodes: 6999,
              children: 1000,
              edits: 1,
            });
            expect(facts['index.metadata-only']).toMatchObject({
              roots: 4000,
              nodes: 6999,
              taskBytesUnchanged: true,
              accepted: true,
            });
            expect(writes).toHaveLength(2);
            const childEdit = expectDefined(writes[0]);
            const metadataEdit = expectDefined(writes[1]);
            expect(
              childEdit.replace('coverage edited #profile/child', 'coverage #profile/child'),
            ).toBe(fixture.files[`${FIXTURE_FOLDER}/projects/Project-000.md`]);
            expect(metadataEdit.replace('budget: 1001\n', 'budget: 1000\n')).toBe(childEdit);
            expect(metadataEdit.split('---\n')[2]).toBe(childEdit.split('---\n')[2]);
          } finally {
            spy.mockRestore();
          }
        }
        expect(
          Object.keys(fixture.files).filter((p) => p.startsWith(`${FIXTURE_FOLDER}/projects/`)),
        ).toHaveLength(100);
      } finally {
        index.destroy();
      }
    },
  );
});
