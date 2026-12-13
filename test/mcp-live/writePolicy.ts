import * as z from 'zod/v4';

const target = z.string();
const budget = z.strictObject({ fieldId: z.literal('property:budget'), value: z.literal(0) });
const metadata = z.strictObject({
  target,
  set: z.strictObject({
    statusId: z.literal('status-2').optional(),
    properties: z.tuple([budget]).optional(),
  }),
});
const boundaries = z
  .strictObject({ start: z.literal('2026-12-27'), end: z.literal('2027-01-07') })
  .partial();
const transfer = z.strictObject({
  target,
  set: boundaries.optional(),
  shift: z
    .strictObject({
      days: z.literal(7),
      scope: z.enum(['project_only', 'project_and_tasks']),
      taskSelection: z.string().optional(),
    })
    .optional(),
});
export function projectChange(id: string, value: unknown, tasks: ReadonlyMap<string, string[]>) {
  if (id === 'metadata') return metadata.safeParse(value).success;
  const result = transfer.safeParse(value);
  if (!result.success) return false;
  const selection = result.data.shift?.taskSelection;
  return selection === undefined || tasks.has(selection);
}

const booking = z.tuple([z.strictObject({ title: z.literal('Book hall') })]);
const festival = z.tuple([
  z.strictObject({
    name: z.literal('Festival'),
    statusId: z.literal('status-3').optional(),
    tasks: booking.optional(),
  }),
]);
const capture = z.tuple([
  z.strictObject({
    title: z.literal('Call florist'),
    tags: z.tuple([z.enum(['inbox', '#inbox'])]).optional(),
  }),
]);
const print = z.strictObject({
  title: z.literal('Print map'),
  children: z.tuple([z.strictObject({ title: z.literal('Choose paper') })]),
});
const ship = z.strictObject({ title: z.literal('Ship map') });
const creation = z.union([z.tuple([print, ship]), z.tuple([print]), z.tuple([ship])]);

export function allowedItems(id: string, name: string, items: unknown) {
  if (name === 'create_projects') return festival.safeParse(items).success;
  if (id === 'inbox-capture') return capture.safeParse(items).success;
  return (id === 'creation' ? creation : booking).safeParse(items).success;
}

const completion = z.strictObject({
  target,
  set: z.strictObject({ status: z.literal('done'), statusSymbol: z.literal('x') }).partial(),
});
const update = z.strictObject({
  target,
  set: z
    .strictObject({ title: z.literal('Review map'), due: z.literal('2027-01-03') })
    .partial()
    .optional(),
  shift: z.strictObject({ days: z.literal(4), fields: z.tuple([z.literal('due')]) }).optional(),
});
const dates = z.strictObject({
  target,
  set: z
    .strictObject({ start: z.string(), scheduled: z.string(), due: z.string() })
    .partial()
    .optional(),
  shift: z
    .strictObject({ days: z.literal(7), fields: z.array(z.enum(['start', 'scheduled', 'due'])) })
    .optional(),
});
function expectedDates(bulk: boolean, title: string): Record<string, string> {
  if (title === 'Check map')
    return bulk ? { due: '2027-01-06' } : { start: '2026-12-28', due: '2027-01-06' };
  if (!bulk && title === 'Legend') return { scheduled: '2026-12-29' };
  if (bulk && title.startsWith('Map ')) return { due: '2027-01-07' };
  return {};
}
function dateChange(bulk: boolean, title: string, value: unknown) {
  const change = dates.safeParse(value);
  if (!change.success) return false;
  const { set, shift } = change.data;
  if (bulk && shift?.fields.some((f) => f !== 'due') === true) return false;
  const expected = expectedDates(bulk, title);
  return Object.entries(set ?? {}).every(([k, v]) => expected[k] === v);
}

const route = z.strictObject({
  target,
  moveToProject: z.string().optional(),
  addTags: z.array(z.string()).optional(),
  removeTags: z.array(z.enum(['inbox', '#inbox'])).optional(),
});
const tagOnly = z.strictObject({
  target,
  addTags: z.tuple([z.enum(['#task/idea', 'task/idea'])]),
});
const destinations = new Map([
  ['Draw Atlas coastlines', { path: 'projects/Atlas.md', tags: ['cartography'] }],
  ['Нарисовать логотип', { path: 'projects/Фирменный стиль.md', tags: ['design', 'branding'] }],
  ['Купить семена томатов', { path: 'projects/Сад.md', tags: ['gardening'] }],
]);
function routing(title: string, value: unknown, projects: Map<string, string>) {
  const found = destinations.get(title);
  const change = route.safeParse(value);
  if (found === undefined || !change.success) return false;
  const { moveToProject, addTags = [] } = change.data;
  if (moveToProject !== undefined && projects.get(moveToProject) !== found.path) return false;
  return addTags.every((tag) => found.tags.includes(tag.replace(/^#/u, '')));
}

export function taskChange(
  id: string,
  title: string,
  value: unknown,
  projects: Map<string, string>,
) {
  switch (id) {
    case 'completion':
      return completion.safeParse(value).success;
    case 'update':
      return update.safeParse(value).success;
    case 'bulk-dates':
    case 'project-shift':
      return dateChange(id === 'bulk-dates', title, value);
    case 'inbox-tags':
      return title === 'Продумать прототип' && tagOnly.safeParse(value).success;
    case 'inbox-routing':
    case 'inbox-triage':
      return routing(title, value, projects);
    default:
      return false;
  }
}
