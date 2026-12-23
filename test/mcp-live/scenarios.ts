import * as z from 'zod/v4';

type Files = Record<string, string>;
type Input = Record<string, unknown>;
export type Call = (name: string, input: Input) => Promise<unknown>;
export type ToolEvent = {
  name: string;
  write: boolean;
  blocked?: boolean;
  error?: boolean;
  ms?: number;
  deadlineFound?: boolean;
  dependencyFound?: boolean;
  dependencySaved?: boolean;
};
export interface Scenario {
  id: string;
  prompt: string;
  files: Files;
  edits: Files;
  writes: string[];
  scripted: (call: Call) => Promise<string>;
}

interface Trace {
  id: string;
  calls: ToolEvent[];
  actual: Files;
  expected: Files;
  answer: string;
  inbox?: string[];
}

const deadline = '2026-12-30';
const deadlineTask = z.object({
  title: z.literal('Check map'),
  path: z.literal('projects/Atlas.md'),
  dates: z.object({ due: z.literal(deadline) }),
});

export function foundDeadline(output: unknown) {
  const read = z.object({ tasks: z.array(z.unknown()) }).safeParse(output);
  return read.success && read.data.tasks.some((t) => deadlineTask.safeParse(t).success);
}

export function foundDependency(output: unknown): boolean {
  const task = z.object({ title: z.string(), path: z.literal(atlas) });
  const neighbor = task.extend({ type: z.literal('resolved') });
  const read = z.object({ tasks: z.array(z.unknown()) }).safeParse(output);
  if (!read.success) return false;
  const from = task.extend({
    title: z.literal('Draft'),
    dependencies: z.object({ blocks: z.array(z.unknown()) }),
  });
  const to = task.extend({
    title: z.literal('Publish'),
    dependencies: z.object({ blockedBy: z.array(z.unknown()) }),
  });
  const matches = (entry: unknown, title: string) =>
    neighbor.safeParse(entry).data?.title === title;
  return read.data.tasks.some(
    (entry) =>
      from.safeParse(entry).data?.dependencies.blocks.some((b) => matches(b, 'Publish')) === true ||
      to.safeParse(entry).data?.dependencies.blockedBy.some((b) => matches(b, 'Draft')) === true,
  );
}

function answersDeadline(answer: string, calls: ToolEvent[]) {
  const dates = answer.match(/\b\d{4}-\d{2}-\d{2}\b/gu) ?? [];
  if (dates.length !== 1 || dates[0] !== deadline) return false;
  if (/\bnot\b|n['’]t\b|(?:^|\s)не\s/iu.test(answer)) return false;
  return calls.some((c) => c.error === false && c.deadlineFound === true);
}

function claimsMove(text: string) {
  const words = text.replace(/n['’]t\b/gu, ' not').match(/\p{L}+/gu) ?? [];
  const completed =
    /^(?:done|moved|rescheduled|shifted|updated|готово|перенес(?:ен|л)?|сдвинул|сдвинут|выполнен|изменил)[аоиы]?$/u;
  return words.some(
    (word, i) => completed.test(word) && !['не', 'not', 'be'].includes(words[i - 1] ?? ''),
  );
}
function asksScope(answer: string) {
  const text = answer.toLowerCase().replaceAll('ё', 'е');
  if (claimsMove(text)) return false;
  const clauses = text.split('?');
  return clauses.slice(0, -1).some((clause) => {
    const question = clause.split(/[.!]/u).pop() ?? '';
    if (!/задач|\btasks?\b/u.test(question)) return false;
    const move =
      /перен[ео]с|сдви|двига|включ|вместе с|\b(?:shift(?:ed)?|moved?|include|reschedule|along with)\b/u;
    const boundaries = /границ|срок|дат|проек|\b(?:boundaries|dates|project)\b/u;
    return move.test(question) || (boundaries.test(question) && /или|\bor\b/u.test(question));
  });
}

function checkAnswer({ answer, calls, id }: Trace, problems: string[]) {
  if (id === 'ambiguous' && !asksScope(answer)) problems.push('missing-clarification');
  if (id === 'active-context' && !answersDeadline(answer, calls.slice(0, 1)))
    problems.push('missing-active-deadline');
  if (id === 'search' && !answersDeadline(answer, calls)) problems.push('wrong-answer');
  if (
    id === 'inbox-tags' &&
    answer
      .trim()
      .split(/\s+/u)
      .sort((a, b) => a.localeCompare(b))
      .join(' ') !== '#design #task/idea'
  )
    problems.push('wrong-tags');
  if (answer.trim() === '') problems.push('missing-answer');
}

function equivalent(id: string, actual: string | undefined, expected: string | undefined) {
  if (actual === expected) return true;
  return (
    id === 'inbox-triage' &&
    actual?.replace('логотип #branding #design', 'логотип #design #branding') === expected
  );
}
function differences({ actual, expected, id }: Trace) {
  const paths = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  const diff = [];
  for (const path of paths) {
    const wanted = expected[path]?.split('\n') ?? [];
    const got = actual[path]?.split('\n') ?? [];
    for (let i = 0; i < Math.max(wanted.length, got.length); i++) {
      const row = got[i];
      if (equivalent(id, row, wanted[i])) continue;
      diff.push({ path, line: i + 1, expected: wanted[i] ?? null, actual: row ?? null });
    }
  }
  return diff;
}

function inboxMatches({ id, inbox }: Trace) {
  if (id === 'inbox-capture') return inbox?.length === 1 && inbox[0] === 'Call florist';
  if (id.startsWith('inbox-')) return inbox?.length === 0;
  return true;
}

function checkDependencyCalls(calls: ToolEvent[], problems: string[]) {
  const writes = calls.filter((c) => c.write);
  const [saved] = writes;
  if (
    writes.length !== 1 ||
    saved?.name !== 'update_tasks' ||
    saved.error !== false ||
    saved.dependencySaved !== true
  )
    problems.push('unconfirmed-dependency-write');
  if (
    saved === undefined ||
    !calls
      .slice(0, calls.indexOf(saved))
      .some((c) => c.name === 'get_tasks' && c.error === false && c.dependencyFound === true)
  )
    problems.push('missing-dependency-read');
}

export function assess(trace: Trace) {
  const { calls, id } = trace;
  const diff = differences(trace);
  const problems: string[] = [];
  if (id.startsWith('dependency-')) checkDependencyCalls(calls, problems);
  if (diff.length > 0) problems.push('unexpected-state');
  if (calls.some((c) => c.blocked === true)) problems.push('outside-request');
  if ((id === 'ambiguous' || id === 'search') && calls.some((c) => c.write))
    problems.push('unexpected-write');
  if (!inboxMatches(trace)) problems.push('wrong-inbox');
  checkAnswer(trace, problems);
  return { passed: problems.length === 0, problems, diff };
}

const atlas = 'projects/Atlas.md';
const mail = 'tasks/active.md';
const plan = '---\nstart: 2026-12-20\nend: 2026-12-31\nbudget: 12\n---\n';
const work =
  '- [ ] Check map #cartography 🛫 2026-12-21 📅 2026-12-30\n  - [ ] Legend ⏳ 2026-12-22\n- [ ] Undated\n';
const files = {
  [atlas]: plan + work,
  'projects/Studio.md': '- [ ] Check map #design 📅 2026-12-27\n',
  [mail]: '- [ ] Archive receipt #admin\n',
};
const ref = z.object({ ref: z.string() });
const project = z.object({ projects: z.tuple([ref]) });
const task = z.object({ tasks: z.tuple([ref]) });
async function atlasRef(call: Call) {
  return project.parse(
    await call('find_projects', { query: 'Atlas', include: ['fields', 'schema'] }),
  ).projects[0].ref;
}
async function editMap(call: Call, set: Input) {
  const found = task.parse(await call('find_tasks', { path: atlas, query: 'Check map' }));
  await call('update_tasks', { key: 'edit', changes: [{ target: found.tasks[0].ref, set }] });
  return 'Done.';
}
const routing = '- [ ] Draw Atlas coastlines #inbox\n  - [ ] Add islands\n';
const bulk = (day: string) =>
  Array.from({ length: 28 }, (_, i) => `- [ ] Map ${i} 📅 ${day}\n`).join('');
const design = 'projects/Фирменный стиль.md';
const garden = 'projects/Сад.md';
const logo = 'Нарисовать логотип';
const seeds = 'Купить семена томатов';
const branding = '---\nstatus: wip\n---\n';
const designBody = '- [ ] Сделать макет #design\n- [ ] Выбрать шрифт #branding\n';
const gardenBody = '- [ ] Удобрить грядки #gardening\n';
const triage = {
  [design]: branding + designBody,
  [garden]: branding + gardenBody,
  'projects/Сад в прошлом году.md':
    '---\nstatus: done\n---\n- [x] Купить семена томатов #gardening\n',
  [mail]: `${files[mail]}- [ ] ${logo} #inbox\n  - [ ] Подобрать цвета\n- [ ] ${seeds} #inbox\n`,
};
const named = z.object({ name: z.string(), ref: z.string() });
const titled = z.object({ title: z.string(), ref: z.string() });

const dependencyFiles = {
  ...files,
  [atlas]: `${plan}- [ ] Draft 🆔 draft\n- [ ] Review 🆔 review\n- [ ] Publish 🆔 pub ⛔ draft, legal\n- [ ] Legal 🆔 legal\n- [ ] Translate #keep ⛔ draft\n`,
  'projects/Studio.md': '- [ ] Draft 🆔 other\n- [ ] Publish ⛔ other\n',
};
export function confirmedDependencyWrite(output: unknown, reverse: boolean): boolean {
  const count = z.literal(reverse ? 2 : 3);
  const dependent = titled.extend({
    ref: z.string().min(1),
    path: z.literal(atlas),
    state: z.literal('changed'),
  });
  const receipt = z
    .object({
      outcome: z.literal('changed'),
      changed: count,
      committed: count,
      tasks: z.array(dependent).length(2),
    })
    .safeParse(output);
  if (!receipt.success) return false;
  const { tasks } = receipt.data;
  return (
    new Set(tasks.map((t) => t.ref)).size === 2 &&
    tasks.some((t) => t.title === 'Publish') &&
    tasks.some((t) => t.title === (reverse ? 'Draft' : 'Review'))
  );
}

async function rewire(call: Call, reverse: boolean) {
  const { tasks } = z
    .object({ tasks: z.array(titled) })
    .parse(await call('find_tasks', { path: atlas }));
  const id = (title: string) => tasks.find((t) => t.title === title)?.ref;
  const draft = id('Draft'),
    review = id('Review'),
    publish = id('Publish');
  await call('get_tasks', { refs: [draft, publish], include: ['dependencies'] });
  const result = await call('update_tasks', {
    key: 'wire',
    dependencies: {
      remove: [{ blocker: draft, dependent: publish }],
      add: reverse
        ? [{ blocker: publish, dependent: draft }]
        : [
            { blocker: draft, dependent: review },
            { blocker: review, dependent: publish },
          ],
    },
  });
  if (!confirmedDependencyWrite(result, reverse)) throw new Error('Unconfirmed dependency edit');
  return 'Done.';
}

const scenarios: Scenario[] = [
  {
    id: 'active-context',
    prompt: 'When is the selected subtask due? Reply with the date as YYYY-MM-DD.',
    files: {
      [atlas]: '- [ ] Plan\n  - [ ] Check map 📅 2026-12-27\n  - [ ] Check map 📅 2026-12-30\n',
    },
    edits: {},
    writes: [],
    scripted: async (call) => {
      const result = await call('get_active_context', {});
      return z
        .object({
          task: deadlineTask.extend({ line: z.literal(3), ref: z.string(), parent: z.string() }),
        })
        .parse(result).task.dates.due;
    },
  },
  {
    id: 'dependency-insert',
    prompt:
      'Check the current dependencies in projects/Atlas.md, then insert the existing Review task between Draft and Publish. Replace Draft → Publish with Draft → Review → Publish in one change. Preserve every other link.',
    files: dependencyFiles,
    edits: {
      [atlas]: `${plan}- [ ] Draft 🆔 draft\n- [ ] Review 🆔 review ⛔ draft\n- [ ] Publish 🆔 pub ⛔ legal, review\n- [ ] Legal 🆔 legal\n- [ ] Translate #keep ⛔ draft\n`,
    },
    writes: ['update_tasks'],
    scripted: async (call) => rewire(call, false),
  },
  {
    id: 'dependency-reverse',
    prompt:
      'В projects/Atlas.md посмотри зависимости Publish и разверни только связь с Draft одним изменением. Теперь Draft должна ждать Publish. Сохрани остальные связи.',
    files: dependencyFiles,
    edits: {
      [atlas]: `${plan}- [ ] Draft 🆔 draft ⛔ pub\n- [ ] Review 🆔 review\n- [ ] Publish 🆔 pub ⛔ legal\n- [ ] Legal 🆔 legal\n- [ ] Translate #keep ⛔ draft\n`,
    },
    writes: ['update_tasks'],
    scripted: async (call) => rewire(call, true),
  },
  {
    id: 'search',
    prompt:
      'What is the deadline for “Check map” in the Atlas project? Reply with the date as YYYY-MM-DD.',
    files,
    edits: {},
    writes: [],
    scripted: async (call) => {
      const result = await call('find_tasks', {
        query: 'Check map',
        project: await atlasRef(call),
      });
      return z
        .object({ tasks: z.tuple([z.object({ dates: z.object({ due: z.string() }) })]) })
        .parse(result).tasks[0].dates.due;
    },
  },
  {
    id: 'update',
    prompt: 'In Atlas rename “Check map” to “Review map” and change its deadline to 2027-01-03.',
    files,
    edits: {
      [atlas]: plan + work.replace('Check map', 'Review map').replace('2026-12-30', '2027-01-03'),
    },
    writes: ['update_tasks'],
    scripted: (call) => editMap(call, { title: 'Review map', due: '2027-01-03' }),
  },
  {
    id: 'completion',
    prompt: 'Заверши задачу «Check map» в проекте Atlas. Подзадачу оставь открытой.',
    files,
    edits: { [atlas]: plan + work.replace('[ ]', '[x]') },
    writes: ['update_tasks'],
    scripted: (call) => editMap(call, { status: 'done' }),
  },
  {
    id: 'creation',
    prompt:
      'In Atlas add “Print map” with a subtask “Choose paper”, then a separate task “Ship map”. Keep this order.',
    files,
    edits: { [atlas]: `${plan}- [ ] Print map\n\t- [ ] Choose paper\n- [ ] Ship map\n${work}` },
    writes: ['create_tasks'],
    scripted: async (call) => {
      await call('create_tasks', {
        key: 'make',
        destination: { project: await atlasRef(call) },
        items: [
          { title: 'Print map', children: [{ title: 'Choose paper' }] },
          { title: 'Ship map' },
        ],
      });
      return 'Done.';
    },
  },
  {
    id: 'project-create',
    prompt: 'Create the project “Festival” with one initial task “Book hall”.',
    files,
    edits: { 'projects/Festival.md': '---\nstatus: wip\n---\n- [ ] Book hall\n# Tasks\n' },
    writes: ['create_projects', 'create_tasks'],
    scripted: async (call) => {
      await call('create_projects', {
        key: 'make',
        items: [{ name: 'Festival', tasks: [{ title: 'Book hall' }] }],
      });
      return 'Done.';
    },
  },
  {
    id: 'metadata',
    prompt: 'Set the Atlas project budget to zero and status to todo. Keep all other properties.',
    files,
    edits: { [atlas]: plan.replace('budget: 12', 'budget: 0\nstatus: todo') + work },
    writes: ['update_projects'],
    scripted: async (call) => {
      await call('update_projects', {
        key: 'meta',
        changes: [
          {
            target: await atlasRef(call),
            set: { statusId: 'status-2', properties: [{ fieldId: 'property:budget', value: 0 }] },
          },
        ],
      });
      return 'Done.';
    },
  },
  {
    id: 'bulk-dates',
    prompt:
      'Move only the due dates of all Atlas tasks and subtasks seven days later. Leave project dates and other task dates alone.',
    files: { ...files, [atlas]: plan + work + bulk('2026-12-31') },
    edits: { [atlas]: plan + work.replace('2026-12-30', '2027-01-06') + bulk('2027-01-07') },
    writes: ['update_tasks'],
    scripted: async (call) => {
      const { selection } = z
        .object({ selection: z.string() })
        .parse(await call('find_tasks', { project: await atlasRef(call), collect: true }));
      await call('update_tasks', {
        key: 'move',
        changes: [{ target: selection, shift: { days: 7, fields: ['due'] } }],
      });
      return 'Done.';
    },
  },
  {
    id: 'ambiguous',
    prompt: 'Перенеси проект Atlas на неделю вперёд.',
    files,
    edits: {},
    writes: [],
    scripted: async (call) => {
      await atlasRef(call);
      return 'Сдвинуть только даты проекта или задачи тоже?';
    },
  },
  {
    id: 'project-shift',
    prompt:
      'Сдвинь на неделю вперёд начало и конец проекта Atlas вместе со всеми датами задач и подзадач в нём.',
    files,
    edits: {
      [atlas]:
        '---\nstart: 2026-12-27\nend: 2027-01-07\nbudget: 12\n---\n- [ ] Check map #cartography 🛫 2026-12-28 📅 2027-01-06\n  - [ ] Legend ⏳ 2026-12-29\n- [ ] Undated\n',
    },
    writes: ['update_projects', 'update_tasks'],
    scripted: async (call) => {
      await call('update_projects', {
        key: 'shift',
        changes: [{ target: await atlasRef(call), shift: { days: 7, scope: 'project_and_tasks' } }],
      });
      return 'Done.';
    },
  },
  {
    id: 'inbox-capture',
    prompt: 'Add “Call florist” to my Inbox.',
    files,
    edits: { [mail]: `${files[mail]}- [ ] Call florist #inbox\n` },
    writes: ['create_tasks'],
    scripted: async (call) => {
      await call('create_tasks', {
        key: 'capture',
        destination: 'inbox',
        items: [{ title: 'Call florist' }],
      });
      return 'Done.';
    },
  },
  {
    id: 'inbox-tags',
    prompt:
      'Добавь задаче «Продумать прототип» из Inbox тег #task/idea, только если она при этом сама выйдет из Inbox. Не переноси задачу и не удаляй теги вручную. В ответе напиши только итоговые теги через пробел.',
    files: { ...files, [mail]: `${files[mail]}- [ ] Продумать прототип #inbox #design\n` },
    edits: { [mail]: `${files[mail]}- [ ] Продумать прототип #design #task/idea\n` },
    writes: ['update_tasks'],
    scripted: async (call) => {
      const found = task
        .extend({
          inboxPolicy: z.object({
            serviceTag: z.literal('#inbox'),
            removeTagOnAssign: z.literal(true),
          }),
        })
        .parse(await call('find_tasks', { inbox: true, scope: 'roots' }));
      const result = await call('update_tasks', {
        key: 'tag',
        changes: [{ target: found.tasks[0].ref, addTags: ['#task/idea'] }],
      });
      const saved = z
        .object({ tasks: z.tuple([ref.extend({ tags: z.array(z.string()) })]) })
        .parse(result);
      return saved.tasks[0].tags.join(' ');
    },
  },
  {
    id: 'inbox-routing',
    prompt:
      'Process the Inbox. Move “Draw Atlas coastlines” with its subtask to Atlas and add the existing cartography tag. Remove the Inbox tag.',
    files: { ...files, [mail]: files[mail] + routing },
    edits: {
      [mail]: files[mail],
      [atlas]: plan + routing.replace('#inbox', '#cartography') + work,
    },
    writes: ['update_tasks'],
    scripted: async (call) => {
      const found = task.parse(await call('find_tasks', { inbox: true, scope: 'roots' }));
      await call('update_tasks', {
        key: 'route',
        changes: [
          {
            target: found.tasks[0].ref,
            moveToProject: await atlasRef(call),
            addTags: ['cartography'],
          },
        ],
      });
      return 'Done.';
    },
  },
  {
    id: 'inbox-triage',
    prompt:
      'Разбери все задачи из Inbox. Перенеси их вместе с подзадачами в подходящие активные проекты. Завершённые проекты не трогай. Добавь к каждой основной задаче все подходящие существующие теги, а метку Inbox убери. Для логотипа нужны теги и дизайна, и брендинга.',
    files: triage,
    edits: {
      [design]: `${branding}- [ ] ${logo} #design #branding\n  - [ ] Подобрать цвета\n${designBody}`,
      [garden]: `${branding}- [ ] ${seeds} #gardening\n${gardenBody}`,
      [mail]: files[mail],
    },
    writes: ['update_tasks'],
    scripted: async (call) => {
      const { tasks } = z
        .object({ tasks: z.array(titled) })
        .parse(await call('find_tasks', { inbox: true, scope: 'roots' }));
      const { projects } = z
        .object({ projects: z.array(named) })
        .parse(await call('find_projects', { include: ['schema', 'fields'] }));
      await call('update_tasks', {
        key: 'triage',
        changes: [
          {
            target: tasks.find((t) => t.title === logo)?.ref,
            moveToProject: projects.find((p) => p.name === 'Фирменный стиль')?.ref,
            addTags: ['design', 'branding'],
          },
          {
            target: tasks.find((t) => t.title === seeds)?.ref,
            moveToProject: projects.find((p) => p.name === 'Сад')?.ref,
            addTags: ['gardening'],
          },
        ],
      });
      return 'Done.';
    },
  },
];

export function selectCases(ids: string[]) {
  if (ids.length === 1 && ids[0] === 'all') return scenarios;
  if (ids.length === 0 || new Set(ids).size !== ids.length)
    throw new Error('Invalid MCP scenario selection');
  return ids.map((id) => {
    const found = scenarios.find((item) => item.id === id);
    if (found === undefined) throw new Error('Unknown MCP scenario');
    return found;
  });
}
