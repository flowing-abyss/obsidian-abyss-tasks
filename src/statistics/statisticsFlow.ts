import type { UiKey } from '../languages/messages';
import {
  bucketAt,
  dateInterval,
  dateOf,
  dayOf,
  weekFloor,
  type StatisticsBucket,
  type StatisticsCalendar,
} from './statisticsCalendar';
import {
  bands,
  labeledBands,
  numeric,
  type StatisticsChartModel,
  type StatisticsMark,
} from './statisticsChartModel';
import { active, inScope } from './statisticsDataset';
import { dateProblem } from './statisticsDates';
import { finish, metric } from './statisticsViews';
import { required, sorted } from './statisticsWork';
import type {
  StatisticsAction,
  StatisticsContext,
  StatisticsMetric,
  StatisticsSection,
  StatisticsTask,
  StatisticsViewModel,
} from './types';
export function datedEvent(
  t: StatisticsTask,
  event: 'created' | 'completed' | 'cancelled',
  calendar: StatisticsCalendar,
): number | undefined {
  let value = t.created;
  if (event === 'completed') value = t.status === 'done' ? t.completion : undefined;
  if (event === 'cancelled') value = t.status === 'cancelled' ? t.cancelled : undefined;
  if (value === undefined) return undefined;
  const day = dayOf(value);
  return day <= calendar.todayDay ? day : undefined;
}
type EligibilityField = 'created' | 'completed' | 'cancelled' | 'due';
function dateApplies(task: StatisticsTask, field: EligibilityField): boolean {
  if (field === 'completed') return task.status === 'done';
  if (field === 'cancelled') return task.status === 'cancelled';
  return true;
}
async function datePopulation(
  ctx: StatisticsContext,
  field: EligibilityField,
): Promise<readonly [number[], number[]]> {
  const known: number[] = [],
    unavailable: number[] = [];
  for (const task of ctx.dataset.tasks) {
    if (
      (ctx.request.view !== 'cohorts' || !task.recurring) &&
      dateApplies(task, field) &&
      inScope(task, ctx.request.scope, ctx.request.projectStatus)
    ) {
      const valid =
        field === 'due'
          ? task.due !== undefined
          : datedEvent(task, field, ctx.calendar) !== undefined;
      (valid ? known : unavailable).push(task.index);
    }
    await ctx.budget.step();
  }
  return [known, unavailable];
}
/** Scope-wide applicability, independent of the selected-period event numerator. */
export async function dateEligibility(
  ctx: StatisticsContext,
  fields: readonly EligibilityField[],
): Promise<StatisticsMetric[]> {
  const metrics: StatisticsMetric[] = [];
  for (const field of fields) {
    const [known, unavailable] = await datePopulation(ctx, field);
    for (const [state, indices] of [
      ['known', known],
      ['unavailable', unavailable],
    ] as const) {
      const id = `${field}-${state}`;
      metrics.push({
        ...metric(id, `${field} date · ${state} in scope`, indices.length, {
          role: 'coverage',
          selectionId: ctx.evidence.tasks(id, indices),
        }),
      });
    }
  }
  return metrics;
}
export function inPeriod(day: number | undefined, calendar: StatisticsCalendar): day is number {
  return day !== undefined && day >= calendar.fromDay && day < calendar.toDay;
}
export function age(t: StatisticsTask, calendar: StatisticsCalendar): number | undefined {
  return t.created === undefined || dayOf(t.created) > calendar.todayDay
    ? undefined
    : calendar.todayDay - dayOf(t.created);
}
export function overdue(t: StatisticsTask, calendar: StatisticsCalendar): boolean {
  return t.due !== undefined && dayOf(t.due) < calendar.todayDay;
}
const AGE_LABELS = ['0-7', '8-14', '15-30', '31-60', '61+'];
export function ageBand(value: number | undefined): number {
  if (value === undefined) return 5;
  const index = [7, 14, 30, 60].findIndex((limit) => value <= limit);
  return index < 0 ? 4 : index;
}
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  if (p === 0.5) {
    const mid = Math.floor(values.length / 2);
    return values.length % 2 === 0
      ? (required(values[mid - 1]) + required(values[mid])) / 2
      : required(values[mid]);
  }
  return required(values[Math.max(0, Math.ceil(values.length * p) - 1)]);
}
interface HistogramValue {
  value: number;
  index: number;
}
function histogramLabel(ctx: StatisticsContext, id: string, label: string): string {
  if (label === '1') return `1${ctx.text('dayLabel').toLowerCase()}`;
  return id === 'due-delta' || label === ctx.text('statsSameDay')
    ? label
    : `${label}${ctx.text('days').toLowerCase()}`;
}
function completionContext(ctx: StatisticsContext, task: StatisticsTask): string {
  return ctx.text('statsCompletionEvidence', {
    start: required(task.created),
    end: required(task.completion),
    days: dayOf(required(task.completion)) - dayOf(required(task.created)),
  });
}
async function histogram(
  ctx: StatisticsContext,
  values: readonly HistogramValue[],
  options: { edges: readonly number[]; id: string; unit: string },
): Promise<StatisticsChartModel> {
  const { edges, id, unit } = options;
  const bins = edges.map(() => [] as number[]);
  for (const item of values) {
    let index = edges.findIndex((edge) => item.value <= edge);
    if (index < 0) index = edges.length - 1;
    required(bins[index]).push(item.index);
    await ctx.budget.step();
  }
  const x = labeledBands(ctx.text, unit, (text) =>
    id === 'due-delta'
      ? [
          text('statsEarly7'),
          text('statsEarly1'),
          text('statsOnDue'),
          text('statsLate1'),
          text('statsLate2'),
          text('statsLate4'),
          text('statsLate8'),
          text('statsLate31'),
        ]
      : [text('statsSameDay'), '1', '2-3', '4-7', '8-14', '15-30', '31-60', '61+'],
  );
  return {
    id,
    accessibleLabel: id === 'completion-age' ? ctx.text('statsOneOffAge') : id,
    kind: 'bars',
    x: { ...x, finite: true },
    y: numeric(ctx.text('tasks'), Math.max(0, ...bins.map((bin) => bin.length)), 0, 'count'),
    series: [{ key: 'count', label: ctx.text('tasks'), tone: 'accent' }],
    marks: bins.map((bin, i) => ({
      key: `${id}:${i}`,
      x: required(x.categories[i]),
      y: bin.length,
      selectionId: contextualTasks(ctx, `${id}:${i}`, bin, (task) =>
        id === 'due-delta' ? deadlineContext(task, ctx) : completionContext(ctx, task),
      ),
      observation: {
        title: histogramLabel(ctx, id, required(x.tickLabels[i])[1]),
        values: [{ label: ctx.text('statsCompletions'), value: bin.length, unit: 'tasks' }],
      },
    })),
  };
}
const EVENTS = ['created', 'completed', 'cancelled'] as const;
function addIndex(ids: Map<string, number[]>, key: string, index: number): void {
  const list = ids.get(key) ?? [];
  list.push(index);
  ids.set(key, list);
}
function rhythmTask(
  ctx: StatisticsContext,
  ids: Map<string, number[]>,
  task: StatisticsTask,
): void {
  const { calendar } = ctx;
  for (const event of EVENTS) {
    const day = datedEvent(task, event, calendar);
    if (!inPeriod(day, calendar)) continue;
    addIndex(ids, event, task.index);
    addIndex(
      ids,
      `${event}:${bucketAt(calendar, day)}:${task.recurring ? 'recurring' : 'one-off'}`,
      task.index,
    );
    if (event === 'created') addIndex(ids, `new-${task.status}`, task.index);
  }
  unknownEvents(ctx, ids, task);
  currentAge(ctx, ids, task);
}
function unknownEvents(
  ctx: StatisticsContext,
  ids: Map<string, number[]>,
  task: StatisticsTask,
): void {
  if (datedEvent(task, 'created', ctx.calendar) === undefined)
    addIndex(ids, 'created-unknown', task.index);
  if (task.status === 'done' && datedEvent(task, 'completed', ctx.calendar) === undefined)
    addIndex(ids, 'completed-unknown', task.index);
  if (task.status === 'cancelled' && datedEvent(task, 'cancelled', ctx.calendar) === undefined)
    addIndex(ids, 'cancelled-unknown', task.index);
}
function currentAge(
  ctx: StatisticsContext,
  ids: Map<string, number[]>,
  task: StatisticsTask,
): void {
  const { calendar } = ctx;
  if (task.fileKind !== 'live' || !active(task)) return;
  addIndex(ids, 'open-now', task.index);
  if (task.status === 'in-progress') addIndex(ids, 'in-progress-now', task.index);
  const band = ageBand(age(task, calendar));
  addIndex(ids, `age:${band === 5 ? 'unknown' : band}`, task.index);
  addIndex(ids, `age:${band}:${overdue(task, calendar) ? 'overdue' : 'current'}`, task.index);
}
async function rhythmPopulation(ctx: StatisticsContext): Promise<Map<string, number[]>> {
  const ids = new Map<string, number[]>();
  for (const task of ctx.dataset.tasks) {
    if (inScope(task, ctx.request.scope, ctx.request.projectStatus)) rhythmTask(ctx, ids, task);
    await ctx.budget.step();
  }
  return ids;
}
function bucketNote(ctx: StatisticsContext, bucket: StatisticsBucket): string {
  if (bucket.partial !== true) return '';
  const key = (
    { day: 'statsPartialDay', week: 'statsPartialWeek', month: 'statsPartialMonth' } as const
  )[bucket.granularity ?? 'day'];
  return `${ctx.text(key)} `;
}
function rhythmBucket(
  ctx: StatisticsContext,
  ids: Map<string, number[]>,
  bucket: number,
): StatisticsMark[] {
  const marks: StatisticsMark[] = [];
  let positive = 0,
    negative = 0;
  for (const event of EVENTS) {
    const id = `${event}:${bucket}`,
      list = ['one-off', 'recurring'].flatMap((r) => ids.get(`${id}:${r}`) ?? []),
      recurring = (ids.get(`${id}:recurring`) ?? []).length,
      sign = event === 'created' ? 1 : -1,
      baseline = sign === 1 ? positive : negative,
      interval = required(ctx.calendar.buckets[bucket]);
    marks.push({
      key: id,
      x: interval.key,
      y: baseline + sign * list.length,
      y2: baseline,
      series: event,
      selectionId: ctx.evidence.tasks(id, list),
      weight: list.length,
      observation: {
        title: `${dateInterval(interval.fromDay, interval.toDay)} · ${ctx.text(required(RHYTHM_LABELS[event]))}`,
        values: [{ label: ctx.text('count'), value: list.length, unit: 'tasks' }],
        note:
          bucketNote(ctx, interval) +
          (recurring > 0 ? ctx.text('statsRecurring', { count: recurring }) : ''),
      },
    });
    if (sign === 1) positive += list.length;
    else negative -= list.length;
  }
  return marks;
}
async function rhythmChart(
  ctx: StatisticsContext,
  ids: Map<string, number[]>,
): Promise<StatisticsChartModel> {
  const marks: StatisticsMark[] = [];
  let magnitude = 0;
  for (let i = 0; i < ctx.calendar.buckets.length; i++) {
    for (const mark of rhythmBucket(ctx, ids, i)) {
      marks.push(mark);
      magnitude = Math.max(magnitude, Math.abs(Number(mark.y)));
    }
    await ctx.budget.step();
  }
  return {
    id: 'rhythm',
    accessibleLabel: ctx.text('statsRetained'),
    kind: 'bars',
    layout: 'diverging',
    x: bands(
      '',
      ctx.calendar.buckets.map((b) => b.key),
    ),
    y: {
      ...numeric(ctx.text('tasks'), magnitude, -magnitude, 'count'),
      tickLabels: [-magnitude, 0, magnitude].map(
        (value) => [value, String(Math.abs(value))] as const,
      ),
    },
    series: EVENTS.map((event) => ({
      key: event,
      label: ctx.text(required(RHYTHM_LABELS[event])),
      tone: event,
    })),
    marks,
  };
}
function ageLabel(ctx: StatisticsContext, index: number): string {
  return index === 5
    ? ctx.text('statsAgeUnknown')
    : `${required(AGE_LABELS[index])}${ctx.text('days').toLowerCase()}`;
}
function ageChart(ctx: StatisticsContext, ids: Map<string, number[]>): StatisticsChartModel {
  const x = labeledBands(ctx.text, ctx.text('statsAgeDays'), (text) => [
    ...AGE_LABELS,
    text('statsUnknown'),
  ]);
  const marks: StatisticsMark[] = [];
  for (let i = 0; i < 6; i++) {
    ctx.evidence.tasks(
      `age:${i === 5 ? 'unknown' : i}`,
      ids.get(`age:${i === 5 ? 'unknown' : i}`) ?? [],
    );
    let base = 0;
    for (const state of ['current', 'overdue']) {
      const id = `age:${i}:${state}`,
        list = ids.get(id) ?? [];
      marks.push({
        key: id,
        x: required(x.categories[i]),
        y: base + list.length,
        y2: base,
        series: state,
        selectionId: ctx.evidence.tasks(id, list),
        weight: list.length,
        observation: {
          title: `${ageLabel(ctx, i)} · ${state === 'overdue' ? ctx.text('overdue') : ctx.text('statsNotOverdue')}`,
          values: [{ label: ctx.text('count'), value: list.length, unit: 'tasks' }],
        },
      });
      base += list.length;
    }
  }
  return {
    id: 'ages',
    accessibleLabel: ctx.text('statsOpenAges'),
    kind: 'bars',
    layout: 'stacked',
    x: { ...x, finite: true },
    y: numeric(ctx.text('tasks'), Math.max(0, ...marks.map((m) => Number(m.y))), 0, 'count'),
    series: [
      { key: 'current', label: ctx.text('statsNotOverdue'), tone: 'neutral' },
      { key: 'overdue', label: ctx.text('overdue'), tone: 'overdue' },
    ],
    marks,
  };
}
const RHYTHM_LABELS: Record<string, UiKey> = {
  created: 'statsCreated',
  completed: 'statsCompleted',
  cancelled: 'cancelled',
  'new-open': 'statsNotStarted',
  'new-in-progress': 'inProgress',
  'new-done': 'statsCompleted',
  'new-cancelled': 'cancelled',
  'in-progress-now': 'statsIncludingProgress',
  'open-now': 'statsOpenNow',
  'created-unknown': 'statsCreatedUnknown',
  'completed-unknown': 'statsCompletedUnknown',
  'cancelled-unknown': 'statsCancelledUnknown',
};
function newOutcomes(
  ctx: StatisticsContext,
  metrics: readonly StatisticsMetric[],
): StatisticsSection {
  const values = metrics.filter((value) => value.id.startsWith('new-'));
  const series = values.map((value, index) => ({
    key: value.id,
    label: value.label,
    value: value.value ?? 0,
    selectionId: value.selectionId,
    tone: required((['neutral', 'progress', 'completed', 'cancelled'] as const)[index]),
  }));
  const denominator = values.reduce((sum, value) => sum + (value.value ?? 0), 0);
  const y = labeledBands(ctx.text, '', (text) => [text('statsNewTasks')]);
  let total = 0;
  const marks = values.map((value) => {
    const start = total;
    total += value.value ?? 0;
    return {
      key: value.id,
      series: value.id,
      x: start,
      x2: total,
      y: required(y.categories[0]),
      weight: value.value ?? 0,
      selectionId: value.selectionId,
      observation: {
        title: value.label,
        values: [
          { label: ctx.text('count'), value: value.value, unit: 'tasks' },
          { label: ctx.text('statsCreatedInPeriod'), value: denominator, unit: 'tasks' },
        ],
      },
    };
  });
  return {
    id: 'new-outcomes',
    title: ctx.text('statsCreatedCountTitle', { count: total }),
    reading: ctx.text('statsCurrentStatus'),
    metrics: [],
    legend: series,
    charts: [
      {
        id: 'new-outcomes',
        accessibleLabel: ctx.text('statsNewOutcomes'),
        kind: 'bars',
        layout: 'stacked',
        x: numeric(ctx.text('tasks'), total, 0, 'count'),
        y,
        series,
        marks,
      },
    ],
  };
}
async function rhythm(ctx: StatisticsContext): Promise<StatisticsSection[]> {
  const ids = await rhythmPopulation(ctx),
    chart = await rhythmChart(ctx, ids);
  const metrics = [
    'created',
    'completed',
    'cancelled',
    'new-open',
    'new-in-progress',
    'new-done',
    'new-cancelled',
    'open-now',
    'in-progress-now',
    'created-unknown',
    'completed-unknown',
    'cancelled-unknown',
  ].map((id) =>
    metric(id, ctx.text(required(RHYTHM_LABELS[id])), (ids.get(id) ?? []).length, {
      selectionId: ctx.evidence.tasks(id, ids.get(id) ?? []),
      role: id.endsWith('-unknown') ? 'coverage' : undefined,
    }),
  );
  return [
    {
      id: 'events',
      title: ctx.text('statsTaskDates'),
      reading: ctx.text('statsRhythmReading'),
      metrics: metrics
        .filter(
          (value) =>
            !value.id.startsWith('new-') &&
            value.id !== 'open-now' &&
            value.id !== 'in-progress-now',
        )
        .map((value) => ({ ...value, role: 'coverage' as const })),
      charts: [chart],
      legend: chart.series.map((series) => ({
        ...series,
        value: (ids.get(series.key) ?? []).length,
        selectionId: series.key,
      })),
    },
    newOutcomes(ctx, metrics),
    {
      id: 'current',
      title: `${ctx.text('statsOpenNow')} · ${dateOf(ctx.calendar.todayDay)}`,
      reading: ctx.text('statsOpenReading'),
      metrics: metrics.filter((value) => value.id === 'open-now' || value.id === 'in-progress-now'),
      charts: [ageChart(ctx, ids)],
      legend: [],
    },
  ];
}
const DATE_REASONS: Record<string, UiKey> = {
  'creation-missing': 'statsMissingCreation',
  'creation-invalid': 'statsInvalidCreation',
  'creation-reversed': 'statsReversed',
  'completion-missing': 'statsMissingCompletion',
  'completion-invalid': 'statsInvalidCompletion',
  'completion-future': 'statsFutureCompletion',
};
function contextualTasks(
  ctx: StatisticsContext,
  id: string,
  indices: readonly number[],
  context: (task: StatisticsTask) => string,
): string {
  return ctx.evidence.rows(id, indices.length, (index) => {
    const task = required(ctx.dataset.tasks[required(indices[index])]);
    return ctx.evidence.taskRow(task, context(task));
  });
}
function completionReason(task: StatisticsTask, ctx: StatisticsContext): string | undefined {
  const problem = dateProblem(task, 'completion', ctx.calendar);
  if (problem !== undefined) return `completion-${problem}`;
  const end = dayOf(required(task.completion));
  if (!inPeriod(end, ctx.calendar)) return undefined;
  const creation = dateProblem(task, 'created', ctx.calendar);
  if (creation === 'invalid' || creation === 'missing') return `creation-${creation}`;
  if (dayOf(required(task.created)) > end) return 'creation-reversed';
  return undefined;
}
async function completion(ctx: StatisticsContext): Promise<StatisticsSection[]> {
  const pairs: Array<{ value: number; index: number }> = [],
    groups = new Map<string, number[]>();
  for (const t of ctx.dataset.tasks) {
    if (inScope(t, ctx.request.scope) && !t.recurring && t.status === 'done') {
      const reason = completionReason(t, ctx),
        end = datedEvent(t, 'completed', ctx.calendar);
      if (reason !== undefined) addIndex(groups, reason, t.index);
      else if (inPeriod(end, ctx.calendar))
        pairs.push({ value: end - dayOf(required(t.created)), index: t.index });
    }
    await ctx.budget.step();
  }
  const values = (await sorted(pairs, (a, z) => a.value - z.value, ctx.budget)).map((p) => p.value);
  const excluded = ['creation-missing', 'creation-invalid', 'creation-reversed'].flatMap(
    (id) => groups.get(id) ?? [],
  );
  const problemMetrics = Object.entries(DATE_REASONS).map(([id, key]) => {
    const reason = ctx.text(key);
    const indices = groups.get(id) ?? [];
    return metric(
      id,
      id.startsWith('completion-') ? `${reason} · scope-wide` : reason,
      indices.length,
      {
        selectionId: contextualTasks(ctx, id, indices, () => reason),
        role: id.startsWith('completion-') || indices.length === 0 ? 'coverage' : undefined,
      },
    );
  });
  return [
    {
      id: 'completion',
      title: ctx.text('statsCompletionDays'),
      reading: ctx.text('statsCompletionReading'),
      emptyMessage: pairs.length === 0 ? ctx.text('statsNoPairs') : undefined,
      metrics: [
        metric(
          'valid-pairs',
          ctx.text('statsMeasured'),
          pairs.length,
          contextualTasks(
            ctx,
            'valid-pairs',
            pairs.map((p) => p.index),
            (task) => completionContext(ctx, task),
          ),
        ),
        metric('missing-pairs', ctx.text('statsExcluded'), excluded.length, {
          role: 'coverage',
          selectionId: contextualTasks(ctx, 'missing-pairs', excluded, (t) =>
            ctx.text(required(DATE_REASONS[required(completionReason(t, ctx))])),
          ),
        }),
        ...problemMetrics,
        metric('median', ctx.text('statsMedian'), percentile(values, 0.5), { unit: 'days' }),
        metric('p90', ctx.text('statsPercentile'), percentile(values, 0.9), { unit: 'days' }),
      ],
      charts: [
        await histogram(ctx, pairs, {
          edges: [0, 1, 3, 7, 14, 30, 60, Infinity],
          id: 'completion-age',
          unit: ctx.text('daysLabel'),
        }),
      ],
      legend: [],
    },
  ];
}
function deadlineOutcome(t: StatisticsTask, c: StatisticsCalendar): string {
  if (t.status === 'cancelled') return 'cancelled';
  if (active(t)) {
    if (t.fileKind === 'archive') return 'archived-open';
    return overdue(t, c) ? 'overdue' : 'upcoming';
  }
  const end = datedEvent(t, 'completed', c);
  if (end === undefined) return 'unknown';
  return end <= dayOf(required(t.due)) ? 'on-time' : 'late';
}
const DEADLINE_LABELS: Record<string, UiKey> = {
  'on-time': 'statsOnTime',
  late: 'statsLate',
  overdue: 'statsStillOverdue',
  upcoming: 'statsDueToday',
  cancelled: 'cancelled',
  unknown: 'statsCompletionUnknown',
  'archived-open': 'statsArchivedOpen',
};
function deadlineContext(task: StatisticsTask, ctx: StatisticsContext): string {
  const { calendar } = ctx;
  const due = ctx.text('statsDue', { date: required(task.due) });
  const problem = dateProblem(task, 'completion', calendar);
  if (task.status === 'done' && problem !== undefined) {
    const reason = ctx.text(required(DATE_REASONS[`completion-${problem}`]));
    return `${due} · ${reason}`;
  }
  if (task.status === 'done')
    return ctx.text('statsDueEvidence', {
      due: required(task.due),
      end: required(task.completion),
      days: dayOf(required(task.completion)) - dayOf(required(task.due)),
    });
  return `${due} · ${ctx.text(required(DEADLINE_LABELS[deadlineOutcome(task, calendar)]))}`;
}
async function deadlinePopulation(
  ctx: StatisticsContext,
): Promise<{ groups: Map<string, number[]>; deltas: Array<{ value: number; index: number }> }> {
  const groups = new Map<string, number[]>(),
    deltas: Array<{ value: number; index: number }> = [];
  for (const t of ctx.dataset.tasks) {
    if (inScope(t, ctx.request.scope) && t.due !== undefined) {
      if (inPeriod(dayOf(t.due), ctx.calendar))
        addIndex(groups, deadlineOutcome(t, ctx.calendar), t.index);
      const end = datedEvent(t, 'completed', ctx.calendar);
      if (inPeriod(end, ctx.calendar)) deltas.push({ value: end - dayOf(t.due), index: t.index });
    }
    await ctx.budget.step();
  }
  return { groups, deltas };
}
async function dueCoverage(ctx: StatisticsContext): Promise<StatisticsMetric[]> {
  const groups = new Map<string, number[]>();
  for (const task of ctx.dataset.tasks) {
    if (inScope(task, ctx.request.scope, ctx.request.projectStatus)) {
      const reason = dateProblem(task, 'due', ctx.calendar);
      if (reason !== undefined) addIndex(groups, reason, task.index);
    }
    await ctx.budget.step();
  }
  return (['missing', 'invalid'] as const).map((reason) => {
    const id = `due-${reason}`,
      label = reason === 'missing' ? ctx.text('statsNoDue') : ctx.text('statsInvalidDue');
    const indices = groups.get(reason) ?? [];
    return metric(id, `${label} · scope-wide`, indices.length, {
      role: 'coverage',
      selectionId: contextualTasks(ctx, id, indices, () => label),
    });
  });
}
async function deadlines(ctx: StatisticsContext): Promise<StatisticsSection[]> {
  const { groups, deltas } = await deadlinePopulation(ctx),
    keys = Object.keys(DEADLINE_LABELS);
  const { marks, maximum } = await deadlineMarks(ctx, groups, keys);
  const series = keys.map((key, index) => ({
    key,
    label: ctx.text(required(DEADLINE_LABELS[key])),
    tone: required(
      (['completed', 'cancelled', 'overdue', 'created', 'neutral', 'muted', 'muted'] as const)[
        index
      ],
    ),
  }));
  return [
    {
      id: 'deadlines',
      title: ctx.text('statsDuePeriod'),
      reading: ctx.text('statsDueReading', { day: dateOf(ctx.calendar.todayDay) }),
      emptyMessage: maximum === 0 ? ctx.text('statsNoneDue') : undefined,
      metrics: [
        ...keys.map((key) =>
          metric(key, ctx.text(required(DEADLINE_LABELS[key])), (groups.get(key) ?? []).length, {
            role: 'coverage',
            selectionId: `deadline:${key}`,
          }),
        ),
        ...(await dateEligibility(ctx, ['due'])),
        ...(await dueCoverage(ctx)),
      ],
      charts: [
        {
          id: 'deadline-outcomes',
          accessibleLabel: ctx.text('statsDueOutcomes'),
          kind: 'bars',
          layout: 'stacked',
          x: bands(
            ctx.text('statsDueDate'),
            ctx.calendar.buckets.map((bucket) => bucket.key),
          ),
          y: numeric(ctx.text('tasks'), maximum, 0, 'count'),
          series,
          marks,
        },
      ],
      legend: series,
    },
    await latenessSection(ctx, deltas),
  ];
}
async function latenessSection(
  ctx: StatisticsContext,
  deltas: Array<{ value: number; index: number }>,
): Promise<StatisticsSection> {
  return {
    id: 'lateness',
    title: ctx.text('statsDeviation'),
    reading: ctx.text('statsDeviationReading'),
    emptyMessage: deltas.length === 0 ? ctx.text('statsNoDeviation') : undefined,
    metrics: [
      metric(
        'dated-completions',
        ctx.text('statsMeasured'),
        deltas.length,
        contextualTasks(
          ctx,
          'dated-completions',
          deltas.map((p) => p.index),
          (t) => deadlineContext(t, ctx),
        ),
      ),
    ],
    charts: [
      {
        ...(await histogram(ctx, deltas, {
          edges: [-7, -1, 0, 1, 3, 7, 30, Infinity],
          id: 'due-delta',
          unit: ctx.text('statsDaysDue'),
        })),
        accessibleLabel: ctx.text('statsDueDifference'),
      },
    ],
    legend: [],
  };
}
async function deadlineMarks(
  ctx: StatisticsContext,
  groups: Map<string, number[]>,
  keys: readonly string[],
): Promise<{ marks: StatisticsMark[]; maximum: number }> {
  const { calendar: c, budget: b, dataset } = ctx;
  const marks: StatisticsMark[] = [];
  const buckets = c.buckets.map(() => new Map<string, number[]>());
  for (const [key, indices] of groups) {
    contextualTasks(ctx, `deadline:${key}`, indices, (t) => deadlineContext(t, ctx));
    for (const index of indices) {
      const task = required(dataset.tasks[index]);
      const bucket = required(buckets[bucketAt(c, dayOf(required(task.due)))]);
      const list = bucket.get(key) ?? [];
      list.push(index);
      bucket.set(key, list);
      await b.step();
    }
  }
  let maximum = 0;
  for (let i = 0; i < buckets.length; i++) {
    let base = 0;
    for (const key of keys) {
      const list = required(buckets[i]).get(key) ?? [];
      marks.push({
        key: `${i}:${key}`,
        x: required(c.buckets[i]).key,
        y: base + list.length,
        y2: base,
        weight: list.length,
        series: key,
        selectionId: contextualTasks(ctx, `deadline:${i}:${key}`, list, (t) =>
          deadlineContext(t, ctx),
        ),
        observation: {
          note: bucketNote(ctx, required(c.buckets[i])),
          title: `${ctx.text('statsDue', { date: dateInterval(required(c.buckets[i]).fromDay, required(c.buckets[i]).toDay) })} · ${ctx.text(required(DEADLINE_LABELS[key]))}`,
          values: [{ label: ctx.text('count'), value: list.length, unit: 'tasks' }],
        },
      });
      base += list.length;
    }
    maximum = Math.max(maximum, base);
  }
  return { marks, maximum };
}
interface Cohort {
  indices: number[];
  youngest: number;
  within: number[];
  unknown: number;
  cancelled: number;
}
const HORIZONS = [1, 3, 7, 14, 30];
function cohortOutcome(
  task: StatisticsTask,
  horizon: number,
  calendar: StatisticsCalendar,
): 'within' | 'later' | 'open' | 'cancelled' | 'unknown' {
  if (task.status === 'cancelled') return 'cancelled';
  if (active(task)) return 'open';
  const end = datedEvent(task, 'completed', calendar),
    created = dayOf(required(task.created));
  if (end === undefined || end < created) return 'unknown';
  return end - created <= horizon ? 'within' : 'later';
}
function countCohort(cohort: Cohort, task: StatisticsTask, calendar: StatisticsCalendar): void {
  cohort.indices.push(task.index);
  cohort.youngest = Math.max(cohort.youngest, dayOf(required(task.created)));
  const initial = cohortOutcome(task, 1, calendar);
  if (initial === 'cancelled') cohort.cancelled++;
  if (initial === 'unknown') cohort.unknown++;
  for (let i = 0; i < HORIZONS.length; i++)
    if (cohortOutcome(task, required(HORIZONS[i]), calendar) === 'within')
      cohort.within[i] = required(cohort.within[i]) + 1;
}
function cohortContext(
  ctx: StatisticsContext,
  task: StatisticsTask,
  horizon: number,
  calendar: StatisticsCalendar,
): string | undefined {
  const outcome = cohortOutcome(task, horizon, calendar);
  const labels = {
    within: ctx.text('statsCompletedWithin', { days: horizon }),
    later: ctx.text('statsCompletedAfter', { days: horizon }),
    open: undefined,
    cancelled: undefined,
    unknown: ctx.text('statsCompletionAgeUnknown'),
  };
  return labels[outcome];
}
async function cohortGroups(ctx: StatisticsContext): Promise<Map<number, Cohort>> {
  const groups = new Map<number, Cohort>();
  for (const task of ctx.dataset.tasks) {
    const created = datedEvent(task, 'created', ctx.calendar);
    if (
      !task.recurring &&
      inScope(task, ctx.request.scope, ctx.request.projectStatus) &&
      inPeriod(created, ctx.calendar)
    ) {
      const week = weekFloor(created, ctx.request.firstDayOfWeek),
        cohort = groups.get(week) ?? {
          indices: [],
          youngest: -Infinity,
          within: [0, 0, 0, 0, 0],
          unknown: 0,
          cancelled: 0,
        };
      countCohort(cohort, task, ctx.calendar);
      groups.set(week, cohort);
    }
    await ctx.budget.step();
  }
  return groups;
}
function cohortState(mature: boolean, unknown: number): StatisticsMark['state'] {
  if (!mature) return 'immature';
  return unknown > 0 ? 'unknown' : 'measured';
}
function cohortText(mature: boolean, unknown: number, percent: number): string {
  if (!mature) return '…';
  return unknown > 0 ? '?' : `${Number(percent.toFixed(1))}%`;
}
function cohortMaturity(ctx: StatisticsContext, mature: boolean, unknown: number): string {
  if (!mature) return ctx.text('notYetObservable');
  return unknown > 0 ? ctx.text('statsTimingUnknown') : ctx.text('statsMature');
}
function cohortMarks(ctx: StatisticsContext, week: number, cohort: Cohort): StatisticsMark[] {
  return HORIZONS.map((horizon, i) => {
    const mature = ctx.calendar.todayDay > cohort.youngest + horizon,
      within = required(cohort.within[i]);
    return {
      key: `${week}:${horizon}`,
      x: horizon,
      y: dateOf(week),
      state: cohortState(mature, cohort.unknown),
      displayText: cohortText(mature, cohort.unknown, (within / cohort.indices.length) * 100),
      weight: mature && cohort.unknown === 0 ? (within / cohort.indices.length) * 100 : undefined,
      numerator: within,
      denominator: cohort.indices.length,
      selectionId: ctx.evidence.rows(
        `cohort:${week}:${horizon}`,
        cohort.indices.length,
        (index) => {
          const task = required(ctx.dataset.tasks[required(cohort.indices[index])]);
          return ctx.evidence.taskRow(task, cohortContext(ctx, task, horizon, ctx.calendar));
        },
      ),
      observation: {
        title: ctx.text('statsCohortCell', {
          dates: dateInterval(
            Math.max(week, ctx.calendar.fromDay),
            Math.min(week + 7, ctx.calendar.toDay),
          ),
          days: horizon,
        }),
        values: [
          {
            label: ctx.text('statsCompletedWithin', { days: horizon }),
            value: within,
            unit: 'tasks',
          },
          { label: ctx.text('statsCreatedWeek'), value: cohort.indices.length, unit: 'tasks' },
          {
            label: ctx.text('statsShare'),
            value: mature && cohort.unknown === 0 ? (within / cohort.indices.length) * 100 : null,
            unit: '%',
          },
          {
            label: ctx.text('timing'),
            value: cohortMaturity(ctx, mature, cohort.unknown),
          },
        ],
        note:
          (week < ctx.calendar.fromDay || week + 7 > ctx.calendar.toDay
            ? `${ctx.text('statsPartialWeek')} `
            : '') +
          ctx.text('statsCohortNote', { cancelled: cohort.cancelled, unknown: cohort.unknown }),
      },
      detail: `${within} within ${horizon} days; ${cohort.cancelled} cancelled; ${cohort.unknown} unknown timing`,
    };
  });
}
/** Compact axis counts; observations keep the exact integer population. */
const COHORT_COUNT_FORMAT = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumSignificantDigits: 3,
});
function cohortRowLabel(ctx: StatisticsContext, week: number, size: number): string {
  const first = dateOf(Math.max(week, ctx.calendar.fromDay)),
    last = dateOf(Math.min(week + 7, ctx.calendar.toDay) - 1),
    range = first === last ? first : `${first}-${last.slice(5)}`,
    partial = week < ctx.calendar.fromDay || week + 7 > ctx.calendar.toDay;
  return `${range} · ${COHORT_COUNT_FORMAT.format(size).replace('K', 'k')}${partial ? '*' : ''}`;
}
async function cohorts(ctx: StatisticsContext): Promise<StatisticsViewModel> {
  const groups = await cohortGroups(ctx),
    weeks = await sorted([...groups.keys()], (a, z) => z - a, ctx.budget),
    size = ctx.request.cohortsExpanded === true ? 104 : 8,
    requestedPage = Number.isFinite(ctx.request.page)
      ? Math.max(0, Math.floor(ctx.request.page ?? 0))
      : 0,
    page =
      ctx.request.cohortsExpanded === true
        ? Math.min(requestedPage, Math.max(0, Math.ceil(weeks.length / size) - 1))
        : 0,
    shown = weeks.slice(page * size, (page + 1) * size),
    marks: StatisticsMark[] = [];
  for (const week of shown) {
    marks.push(...cohortMarks(ctx, week, required(groups.get(week))));
    await ctx.budget.step();
  }
  return finish(
    ctx,
    [
      {
        id: 'cohorts',
        title: ctx.text('statsCohortTitle'),
        reading: ctx.text('statsCohortReading'),
        metrics: [
          metric('cohorts', ctx.text('cohorts'), weeks.length),
          ...(await dateEligibility(ctx, ['created'])),
        ],
        charts: [
          {
            id: 'cohorts',
            accessibleLabel: ctx.text('statsHorizon'),
            kind: 'heatmap',
            intensityScale: { domain: [0, 100], unit: '%' },
            x: {
              ...numeric(ctx.text('statsWithin'), 30, 0, 'days'),
              finite: true,
              ticks: HORIZONS,
              tickLabels: HORIZONS.map(
                (value) =>
                  [
                    value,
                    value + ctx.text(value === 1 ? 'dayLabel' : 'days').toLowerCase(),
                  ] as const,
              ),
            },
            y: {
              ...bands(ctx.text('statsCreatedCount'), shown.map(dateOf)),
              tickLabels: shown.map(
                (week) =>
                  [
                    dateOf(week),
                    cohortRowLabel(ctx, week, required(groups.get(week)).indices.length),
                  ] as const,
              ),
            },
            series: [],
            marks,
          },
        ],
        legend: [],
      },
    ],
    cohortActions(ctx, page, weeks.length),
  );
}
function cohortActions(ctx: StatisticsContext, page: number, total: number): StatisticsAction[] {
  if (total <= 8) return [];
  const expanded = ctx.request.cohortsExpanded === true;
  const actions: StatisticsAction[] = [
    {
      type: 'cohorts',
      label: expanded ? ctx.text('statsRecent') : ctx.text('statsOlder'),
      expanded: !expanded,
    },
  ];
  if (expanded && page > 0)
    actions.push({ type: 'page', label: ctx.text('statsNewerWeeks'), page: page - 1 });
  if (expanded && (page + 1) * 104 < total)
    actions.push({ type: 'page', label: ctx.text('statsOlderWeeks'), page: page + 1 });
  return actions;
}
export async function flowView(ctx: StatisticsContext): Promise<StatisticsViewModel> {
  if (ctx.request.view === 'cohorts') return cohorts(ctx);
  const builders = { rhythm, completion, deadlines };
  const view = ctx.request.view;
  const builder = view === 'rhythm' || view === 'completion' ? builders[view] : deadlines;
  const sections = await builder(ctx);
  return finish(ctx, sections, await earlierActivity(ctx));
}

function latestActivity(task: StatisticsTask, ctx: StatisticsContext): number {
  let latest = -Infinity;
  for (const event of EVENTS)
    latest = Math.max(latest, datedEvent(task, event, ctx.calendar) ?? -Infinity);
  return latest;
}
async function earlierActivity(ctx: StatisticsContext): Promise<StatisticsAction[]> {
  if (ctx.request.period === 'all') return [];
  let earlier = false;
  for (const task of ctx.dataset.tasks) {
    if (inScope(task, ctx.request.scope, ctx.request.projectStatus)) {
      const day = latestActivity(task, ctx);
      if (day >= ctx.calendar.fromDay) return [];
      earlier ||= Number.isFinite(day);
    }
    await ctx.budget.step();
  }
  return earlier
    ? [{ type: 'period', label: ctx.text('statsEarlierActivity'), period: 'all' }]
    : [];
}
