import { allocation } from './statisticsAllocation';
import type { StatisticsChartModel } from './statisticsChartModel';
import { labeledBands, numeric } from './statisticsChartModel';
import { inScope } from './statisticsDataset';
import { percentile } from './statisticsFlow';
import {
  contribution,
  ownerTransitions,
  recordedSpans,
  trackedMinutes,
} from './statisticsIntervals';
import { patternsSection } from './statisticsPatterns';
import { timeline } from './statisticsTimeline';
import { finish, metric } from './statisticsViews';
import { required, sorted } from './statisticsWork';
import type {
  StatisticsAction,
  StatisticsContext,
  StatisticsEntry,
  StatisticsSection,
  StatisticsViewModel,
} from './types';
interface ClosedSession {
  entry: number;
  minutes: number;
}
interface SessionPopulation {
  entries: ClosedSession[];
  running: number;
  carriedIn: number;
  broken: number;
  future: number;
}
function classifySession(
  ctx: StatisticsContext,
  population: SessionPopulation,
  entry: StatisticsEntry,
): void {
  if (entry.state === 'broken') {
    population.broken++;
    return;
  }
  const start = required(entry.startMs);
  if (entry.state === 'running') {
    if (start < ctx.calendar.startMs) population.carriedIn++;
    else if (start <= ctx.request.nowMs && start < ctx.calendar.civilEndMs) population.running++;
    return;
  }
  if (start < ctx.calendar.startMs || start >= ctx.calendar.civilEndMs) return;
  if (required(entry.endMs) > ctx.request.nowMs) {
    population.future++;
    return;
  }
  population.entries.push({
    entry: entry.index,
    minutes: (required(entry.endMs) - start) / 60000,
  });
}
async function sessionPopulation(ctx: StatisticsContext): Promise<SessionPopulation> {
  const population: SessionPopulation = {
    entries: [],
    running: 0,
    carriedIn: 0,
    broken: 0,
    future: 0,
  };
  for (const entry of ctx.dataset.entries) {
    if (inScope(required(ctx.dataset.tasks[entry.owner]), ctx.request.scope))
      classifySession(ctx, population, entry);
    await ctx.budget.step();
  }
  return population;
}
async function sessionChart(
  ctx: StatisticsContext,
  entries: readonly ClosedSession[],
): Promise<StatisticsChartModel> {
  const edges = [0, 5, 15, 30, 60, 120, 240, Infinity],
    bins = edges.map(() => [] as number[]),
    x = labeledBands(ctx.text, ctx.text('statsMinutes'), (text) => [
      '0',
      text('statsUpTo5'),
      text('statsOver5'),
      text('statsOver15'),
      text('statsOver30'),
      text('statsOver60'),
      text('statsOver120'),
      text('statsOver240'),
    ]);
  for (const item of entries) {
    required(bins[edges.findIndex((edge) => item.minutes <= edge)]).push(item.entry);
    await ctx.budget.step();
  }
  return {
    id: 'session-lengths',
    accessibleLabel: ctx.text('statsFullLengths'),
    kind: 'bars',
    x: { ...x, finite: true },
    y: numeric(ctx.text('sessions'), Math.max(0, ...bins.map((bin) => bin.length)), 0, 'count'),
    series: [],
    marks: bins.map((bin, i) => ({
      key: `session-bin:${i}`,
      x: required(x.categories[i]),
      observation: {
        title: required(x.tickLabels[i])[1] + ctx.text('min').toLowerCase(),
        values: [{ label: ctx.text('sessions'), value: bin.length, unit: 'sessions' }],
      },
      y: bin.length,
      selectionId:
        bin.length > 0
          ? ctx.evidence.rows(`session-bin:${i}`, bin.length, (index) =>
              ctx.evidence.entryRow(required(ctx.dataset.entries[required(bin[index])])),
            )
          : undefined,
    })),
  };
}
async function changesSection(ctx: StatisticsContext): Promise<StatisticsSection> {
  const transitions = await ownerTransitions(ctx.dataset, ctx.request, ctx.calendar, ctx.budget);
  ctx.evidence.rows('recorded-changes', transitions.length, (index) => {
    const transition = required(transitions[index]);
    return {
      ...ctx.evidence.taskRow(
        required(ctx.dataset.tasks[transition.to]),
        ctx.text('statsGap', { minutes: transition.gapMs / 60000 }),
      ),
      relatedNode: required(ctx.dataset.tasks[transition.from]).ref,
      key: `transition:${transition.from}:${transition.to}:${transition.at}:${index}`,
      atMs: transition.at,
    };
  });
  return {
    id: 'changes',
    title: ctx.text('statsSwitches'),
    reading: ctx.text('statsSwitchReading'),
    metrics: [
      metric('recorded-changes', ctx.text('statsRecordedSwitches'), transitions.length, {
        selectionId: 'recorded-changes',
        unit: 'changes',
      }),
    ],
    charts: [],
    legend: [],
  };
}
async function sessions(ctx: StatisticsContext): Promise<StatisticsSection[]> {
  const population = await sessionPopulation(ctx),
    ordered = await sorted(population.entries, (a, z) => a.minutes - z.minutes, ctx.budget),
    values: number[] = [];
  for (const value of ordered) {
    values.push(value.minutes);
    await ctx.budget.step();
  }
  ctx.evidence.rows('sessions', population.entries.length, (index) => {
    const item = required(population.entries[index]);
    return ctx.evidence.entryRow(required(ctx.dataset.entries[item.entry]), item.minutes);
  });
  return [
    {
      id: 'sessions',
      title: ctx.text('statsLengths'),
      reading: ctx.text('statsLengthsReading'),
      emptyMessage: population.entries.length === 0 ? ctx.text('statsNoClosed') : undefined,
      metrics: [
        metric('session-count', ctx.text('statsClosed'), population.entries.length, {
          selectionId: 'sessions',
          unit: 'entries',
        }),
        metric('median', ctx.text('statsMedian'), percentile(values, 0.5), { unit: 'minutes' }),
        metric('p90', ctx.text('statsPercentile'), percentile(values, 0.9), { unit: 'minutes' }),
        metric('running-excluded', ctx.text('statsRunning'), population.running, {
          role: 'coverage',
          unit: 'entries',
        }),
        metric('running-carried-in', ctx.text('statsCarried'), population.carriedIn, {
          role: 'coverage',
          unit: 'entries',
        }),
        metric('broken-excluded', ctx.text('statsBroken'), population.broken, {
          role: 'coverage',
          unit: 'entries',
        }),
        metric('future-end-excluded', ctx.text('statsFutureEnd'), population.future, {
          role: 'coverage',
          unit: 'entries',
        }),
      ],
      charts: [await sessionChart(ctx, population.entries)],
      legend: [],
    },
    await changesSection(ctx),
  ];
}
export async function timeView(ctx: StatisticsContext): Promise<StatisticsViewModel> {
  const { dataset, request: r, calendar: c, evidence: e, budget: b } = ctx;
  const spans = await recordedSpans(dataset, r, c, b);
  const minutes = await trackedMinutes(spans, b);
  e.entryQuery('recorded-time', (entry) => {
    if (!inScope(required(dataset.tasks[entry.owner]), r.scope)) return undefined;
    const amount = contribution(entry, c.startMs, c.endMs, r.nowMs);
    return amount > 0 ? amount : undefined;
  });
  let sections: StatisticsSection[],
    actions: StatisticsAction[] = [],
    chartActions: ReadonlyArray<readonly [string, StatisticsAction]> = [];
  if (r.view === 'patterns') sections = [await patternsSection(ctx, spans)];
  else if (r.view === 'sessions') sections = await sessions(ctx);
  else if (r.view === 'timeline') {
    const result = await timeline(ctx, spans);
    sections = result.sections;
    actions = result.actions;
    chartActions = result.chartActions;
  } else {
    const result = await allocation(ctx, spans);
    sections = result.sections;
    actions = result.actions;
    chartActions = result.chartActions;
  }
  const first = required(sections[0]);
  sections[0] = {
    ...first,
    reading:
      minutes.task > minutes.elapsed
        ? [first.reading, ctx.text('statsOverlap')].filter(Boolean).join(' ')
        : first.reading,
    metrics: [
      metric('recorded-minutes', ctx.text('statsTaskTime'), minutes.task, {
        selectionId: 'recorded-time',
        unit: 'minutes',
      }),
      metric('elapsed-minutes', ctx.text('statsElapsed'), minutes.elapsed, { unit: 'minutes' }),
      ...first.metrics,
    ],
  };
  return finish(ctx, sections, actions, chartActions);
}
