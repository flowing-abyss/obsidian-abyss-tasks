import { createHash } from 'node:crypto';
import { FIXTURE_FOLDER, PROSE_FOLDER, type FixtureKind } from './types.ts';
export { FIXTURE_FOLDER } from './types.ts';

export interface Fixture {
  version: 1;
  anchor: string;
  kind: FixtureKind;
  files: Record<string, string>;
  digest: string;
  roots: number;
  nodes: number;
  archiveRoots: number;
  projects: number;
  maxChildrenPerRoot: number;
  largestRootBytes: number;
  rootsPerFile: Record<string, number>;
  maxRootsPerFile: number;
  sourceSizes: Record<string, { characters: number; bytes: number }>;
  settings: Record<string, unknown>;
}

function dateAt(anchor: string, offset: number): string {
  return new Date(Date.parse(`${anchor}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
}

function planningTokens(anchor: string, id: number, offset: number, date: string): string[] {
  const parts: string[] = [];
  if (id % 5 !== 4) parts.push(`📅 ${date}`);
  if (id % 3 === 0) parts.push(`⏳ ${date} ⏰ ${String(8 + (id % 10)).padStart(2, '0')}:00`);
  if (id % 20 === 3) parts.push(`🛫 ${dateAt(anchor, offset - 2 - (id % 3))}`);
  return parts;
}

function wideChildren(kind: FixtureKind, id: number, date: string): string[] {
  if (kind !== 'wide-tree' || id !== 0) return [];
  return Array.from(
    { length: 999 },
    (_, index) =>
      `  - [ ] Wide child ${index + 1} deterministic long title for canonical profile coverage #profile/child 📅 ${date}`,
  );
}

function taskBlock(anchor: string, id: number, kind: FixtureKind): string {
  if (kind === 'single-note' && (id === 3996 || id === 3998))
    return '- [ ] Duplicate profile root\n  - [ ] Duplicate profile child';
  const block = ordinaryTaskBlock(anchor, id, kind);
  return kind === 'inspector' ? inspectorBlock(anchor, id, block) : block;
}

function inspectorBlock(anchor: string, id: number, block: string): string {
  if (id !== 0 && id !== 4) return block;
  const token = id === 0 ? 'inspectorbenchlong' : 'inspectorbenchshort';
  const lines = [block.replace(`#profile/group${id % 8}`, `#profile/group${id % 8} ${token}`)];
  if (id === 0) {
    const date = dateAt(anchor, -300);
    for (let i = 1; i < 100; i++)
      lines.push(`  - ${date}: Inspector comment ${i} with **status** and [[Profile reference]].`);
    for (let i = 1; i < 100; i++)
      lines.push(`  - [ ] Inspector child ${i} with **status** #profile/child 📅 ${date}`);
  }
  return lines.join('\n');
}
function blockers(id: number, kind: FixtureKind): number[] {
  if (kind !== 'canvas') return id % 4 === 1 ? [id - 1] : [];
  if (id < 2000) return id === 0 ? [] : [id - 1];
  const index = id % 10;
  if (index === 0) return [];
  if (index === 9) return [id - 4, id - 3, id - 2, id - 1];
  return [id - Math.min(index, 4)];
}
function ordinaryTaskBlock(anchor: string, id: number, kind: FixtureKind): string {
  const symbol = [' ', '/', 'x', '-'][id % 4] ?? ' ';
  const offset = symbol === 'x' || symbol === '-' ? -(id % 300) - 1 : (id % 365) - 300;
  const date = dateAt(anchor, offset);
  const created = dateAt(anchor, offset - (id % 120) - 31);
  const parts = [
    `- [${symbol}] Profile task ${id} ${id % 2 === 0 ? 'database' : 'планирование'} #profile/group${id % 8}`,
  ];
  if (id % 20 === 0) parts.push('🔁 every week');
  parts.push(`➕ ${created} ⏱️ 45m`);
  parts.push(...planningTokens(anchor, id, offset, date));
  if (symbol === 'x') parts.push(`✅ ${date}`);
  if (symbol === '-') parts.push(`❌ ${date}`);
  parts.push(`🆔 profile-${id}`);
  const parents = blockers(id, kind).map((parent) => `profile-${parent}`);
  if (parents.length > 0) parts.push(`⛔ ${parents.join(', ')}`);
  const lines = [
    parts.join(' '),
    `  - > Description **rich text** with [[Profile reference]] and scope ${id}.`,
    `  - ${date}: Review evidence and benchmark notes ${id}.`,
  ];
  if (id % 2 === 0) {
    lines.push(`  - ${date}T09:00:00Z → ${date}T09:45:00Z`);
    lines.push(`  - [ ] Child ${id} #profile/child 📅 ${date}`);
  }
  lines.push(...wideChildren(kind, id, date));
  return lines.join('\n');
}

function projectFile(anchor: string, project: number, kind: FixtureKind): string {
  const status = ['inbox', 'todo', 'wip', 'done'][project % 4] ?? 'todo';
  const lines = [
    '---',
    `status: ${status}`,
    `start: ${dateAt(anchor, -30 + (project % 20))}`,
    `end: ${dateAt(anchor, 10 + (project % 30))}`,
    'tags: [profile-project]',
    `budget: ${1000 + project * 50}`,
    'description: Reproducible performance project',
    '---',
    '# Tasks',
  ];
  if (kind === 'single-note') {
    lines.splice(-1, 1, '# Prose', 'Profile editable prose.\n', '# Tasks');
    if (project === 0) for (let i = 0; i < 4000; i++) lines.push(taskBlock(anchor, i, kind));
  } else for (let i = 0; i < 40; i++) lines.push(taskBlock(anchor, project * 40 + i, kind));
  return `${lines.join('\n')}\n`;
}

function addProseNotes(files: Record<string, string>): void {
  const body = Array.from(
    { length: 48 },
    (_, n) =>
      `- Observation ${n + 1} from the meeting\n  Supporting details and follow-up questions.`,
  ).join('\n');
  for (let i = 0; i < 2048; i++) {
    const link = i % 8 === 0 ? ' See [[Profile reference]].' : '';
    files[`${PROSE_FOLDER}Note-${i}.md`] =
      `---\nsection: ${i}\n---\n# Meeting ${i}\nNotes for #profile/prose.${link}\n\n${body}\n`;
  }
}

export function createFixture(anchor: string, kind: FixtureKind = 'standard'): Fixture {
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(anchor) ||
    !Number.isFinite(Date.parse(`${anchor}T12:00:00Z`)) ||
    dateAt(anchor, 0) !== anchor
  )
    throw new Error('Anchor must be a real YYYY-MM-DD date');
  const files: Record<string, string> = {};
  for (let i = 0; i < 100; i++)
    files[`${FIXTURE_FOLDER}/projects/Project-${String(i).padStart(3, '0')}.md`] = projectFile(
      anchor,
      i,
      kind,
    );
  files[`${FIXTURE_FOLDER}/archive.md`] = Array.from(
    { length: 300 },
    (_, i) =>
      `- [x] Archived ${i} #profile/archive ➕ ${dateAt(anchor, -180)} ✅ ${dateAt(anchor, -i % 90)}\n  - ${dateAt(anchor, -i % 90)}T10:00:00Z → ${dateAt(anchor, -i % 90)}T10:30:00Z`,
  ).join('\n');
  files[`${FIXTURE_FOLDER}/inbox.md`] = '# Performance command sandbox\n';
  if (kind === 'single-note') addSearchSources(files);
  if (kind === 'sparse') addProseNotes(files);
  const blocks = Array.from({ length: 4000 }, (_, id) => taskBlock(anchor, id, kind));
  const rootsPerFile = Object.fromEntries(
    Object.entries(files)
      .filter(([name]) => !name.endsWith('/archive.md'))
      .map(([name, content]) => [
        name,
        content.split('\n').filter((line) => line.startsWith('- [')).length,
      ]),
  );
  return {
    version: 1,
    anchor,
    kind,
    files,
    digest: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
    roots: 4000,
    nodes: blocks.reduce(
      (total, block) => total + block.split('\n').filter((line) => line.startsWith('  - [')).length,
      blocks.length,
    ),
    maxChildrenPerRoot: Math.max(
      ...blocks.map((block) => block.split('\n').filter((line) => line.startsWith('  - [')).length),
    ),
    largestRootBytes: Math.max(...blocks.map((block) => Buffer.byteLength(block, 'utf8'))),
    rootsPerFile,
    maxRootsPerFile: Math.max(...Object.values(rootsPerFile)),
    sourceSizes: Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        { characters: content.length, bytes: Buffer.byteLength(content, 'utf8') },
      ]),
    ),
    archiveRoots: 300,
    projects: 100,
    settings: {
      noteTaskCheckboxes: true,
      noteTaskSuggestions: true,
      taskIgnoreQuery: `NOT "${FIXTURE_FOLDER}/"`,
      taskFilePath: `${FIXTURE_FOLDER}/inbox.md`,
      taskArchivePath: `${FIXTURE_FOLDER}/archive.md`,
      taskInsertionMode: 'append',
      taskPrefix: '',
      applyTaskPrefixToSubtasks: false,
      pinnedTags: ['#profile/child'],
      projects: {
        membershipQuery: `"${FIXTURE_FOLDER}/projects/"`,
        createFolder: `${FIXTURE_FOLDER}/projects`,
        statusProperty: 'status',
        startProperty: 'start',
        endProperty: 'end',
        overviewView: 'table',
      },
    },
  };
}

function addSearchSources(files: Record<string, string>): void {
  const body = (size: number): string => {
    const start = 'quartzneedle 😀 ',
      end = ' amberneedle\n';
    return start + 'z'.repeat(size - start.length - end.length) + end;
  };
  for (const [name, size] of [
    ['target', 262144],
    ['over-target', 262145],
    ['ceiling', 4194304],
    ['over-ceiling', 4194305],
  ] as const)
    files[`${FIXTURE_FOLDER}/search/${name}/body.md`] = body(size);
  files[`${FIXTURE_FOLDER}/search/continuation/00.md`] = 'quartzneedle amberneedle\n';
  files[`${FIXTURE_FOLDER}/search/continuation/01.md`] = body(262145);
  files[`${FIXTURE_FOLDER}/paging.md`] =
    `\uFEFF---\r\naliases: [Ada]\r\n---\r\n${'Contact 🙂\r\n'.repeat(10000)}`;
}
