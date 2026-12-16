import { arrow } from '@tanstack/charts/arrow';
import { barY } from '@tanstack/charts/bar';
import { mountChart } from '@tanstack/charts/dom';
import { dot } from '@tanstack/charts/dot';
import { lineY } from '@tanstack/charts/line';
import { decorative } from '@tanstack/charts/mark/decorative';
import { cell, rect } from '@tanstack/charts/rect';
import { ruleX, ruleY } from '@tanstack/charts/rule';
import { scaleBand } from '@tanstack/charts/scales/band';
import { scaleLinear } from '@tanstack/charts/scales/linear';
import { defineChart } from '@tanstack/charts/scene';
import { text } from '@tanstack/charts/text';
import { tooltip } from '@tanstack/charts/tooltip';
import { portal } from '@tanstack/charts/tooltip/portal';
import type {
  ChartMark,
  ChartPositionScaleOptions,
  ChartTooltipInput,
} from '@tanstack/charts/types';
import { uiFragment, uiText } from '../../languages/messages';
import type { StatisticsAxis, StatisticsChartModel, StatisticsMark } from '../../statistics';
import type { StatisticsChartHandle, StatisticsChartRenderer } from './StatisticsChart';
import {
  statisticsIntensityPaint,
  statisticsMarkContent,
  statisticsNumber,
  statisticsSeriesOpacity,
  statisticsSeriesPaint,
} from './statisticsFormat';

type Value = number | string;
type HostOptions = Parameters<typeof mountChart<StatisticsMark, Value, Value>>[1];
type RenderMark = ChartMark<StatisticsMark, Value, Value>;
const FOREGROUND = 'var(--text-normal)';
const MUTED = 'var(--text-muted)';
const BACKGROUND = 'var(--background-primary)';
const ACCENT = 'var(--interactive-accent)';
const SCATTER_MARGIN = { top: 16, right: 16, bottom: 42, left: 76 };
const NETWORK_MARGIN = { top: 35, left: 55, right: 55, bottom: 20 };
const TIMELINE_MARGIN = { top: 12, left: 116, right: 12, bottom: 40 };
const CHART_MARGINS: Partial<Record<StatisticsChartModel['kind'], typeof TIMELINE_MARGIN>> = {
  scatter: SCATTER_MARGIN,
  network: NETWORK_MARGIN,
  timeline: TIMELINE_MARGIN,
};

interface FiniteLabels {
  readonly count: number;
  readonly width: number;
  readonly left: number;
}
function finiteLabels(host: HTMLElement, model: StatisticsChartModel): FiniteLabels | undefined {
  const axis = model.x;
  if (axis.finite !== true) return undefined;
  const labels =
    axis.tickLabels?.map(([, label]) => label) ?? (axis.type === 'band' ? axis.categories : []);
  const measure = host.createSpan({ cls: 'abyss-statistics-axis-measure' });
  const width = (label: string): number => {
    measure.textContent = label;
    const measured = measure.getBoundingClientRect().width;
    return measured > 0 ? measured : label.length * 6;
  };
  try {
    const longestY = (model.y.tickLabels?.map(([, label]) => label) ?? []).reduce(
      (longest, label) => (label.length > longest.length ? label : longest),
      '',
    );
    return {
      count: labels.length,
      width: Math.max(0, ...labels.map((label) => width(shortLabel(label, 24)))),
      left: Math.max(60, width(longestY) + 36),
    };
  } finally {
    measure.remove();
  }
}
function compactFinite(labels: FiniteLabels | undefined, width: number): boolean {
  return (
    labels !== undefined &&
    labels.width + 8 > (width - labels.left - 16) / Math.max(1, labels.count)
  );
}

function finiteBottom(labels: FiniteLabels | undefined, width: number): number {
  // Rotated tick extent plus a complete axis title and ordinary spacing.
  return labels !== undefined && compactFinite(labels, width)
    ? Math.ceil(labels.width * 0.97) + 48
    : 0;
}

function chartMargin(
  model: StatisticsChartModel,
  bottom: number,
): { margin?: Partial<typeof TIMELINE_MARGIN> } {
  // Ordinary axis margins preserve 28px row pitch without reserving absent rows.
  if (bottom > 0) return { margin: { bottom } };
  if (model.id === 'completion-origins' && model.y.type === 'band')
    return { margin: { top: 12, bottom: 36 } };
  const margin =
    model.rowViewport === true
      ? { top: 0, bottom: 0, left: 160, right: 64 }
      : CHART_MARGINS[model.kind];
  return margin === undefined ? {} : { margin };
}

function height(model: StatisticsChartModel, bottom: number): number {
  if (model.rowViewport === true && model.y.type === 'band') return model.y.categories.length * 32;
  if (model.id === 'allocation-focus') return 288;
  return baseHeight(model) + Math.max(0, bottom - 42);
}
function baseHeight(model: StatisticsChartModel): number {
  if (model.y.type === 'number') return numericHeight(model, model.y.domain[1]);
  if (model.kind === 'bars' && model.x.type === 'number')
    return model.y.categories.length * 28 + 48;
  if (model.kind === 'heatmap' || model.kind === 'timeline')
    return Math.max(150, model.y.categories.length * (model.kind === 'timeline' ? 36 : 26) + 48);
  return model.facet === undefined ? 250 : 205;
}
function numericHeight(model: StatisticsChartModel, max: number): number {
  if (model.kind === 'network') return Math.min(640, Math.max(180, max * 40 + 60));
  if (model.kind === 'timeline') return max * 14 + 48;
  return model.facet === undefined ? 250 : 205;
}
function measuredWidth(host: HTMLElement): number {
  const width = host.clientWidth > 0 ? host.clientWidth : host.getBoundingClientRect().width;
  return width > 0 ? width : 320;
}
function number(mark: StatisticsMark, channel: 'x' | 'y'): number {
  const value = mark[channel];
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(`Statistics ${channel} coordinate must be finite`);
  return value;
}
function bandPadding(model: StatisticsChartModel): number {
  if (model.kind === 'bars') return 0.18;
  return model.kind === 'timeline' ? 0.12 : 0;
}
function positionScale(
  model: StatisticsChartModel,
  side: 'x' | 'y',
): ChartPositionScaleOptions<Value>['scale'] {
  const value = model[side];
  if (value.type === 'band') {
    const scale = scaleBand<string>().domain(value.categories);
    if (model.id === 'completion-origins' && side === 'y')
      return scale.paddingInner(0.18).paddingOuter(0.09);
    return model.rowViewport === true
      ? scale.paddingInner(0.25).paddingOuter(0.125)
      : scale.padding(bandPadding(model));
  }
  if (model.kind === 'heatmap')
    return scaleBand<number>().domain([...new Set(model.marks.map((mark) => number(mark, side)))]);
  return scaleLinear().domain([...value.domain]);
}
function tickCandidates(value: StatisticsAxis, width: number): number[] | undefined {
  if (value.type !== 'number') return undefined;
  const step = Math.max(1, Math.ceil((value.domain[1] - value.domain[0]) / 4));
  const counts =
    value.unit === 'count'
      ? Array.from(
          { length: Math.floor((value.domain[1] - Math.ceil(value.domain[0])) / step) + 1 },
          (_, i) => Math.ceil(value.domain[0]) + i * step,
        )
      : undefined;
  const candidates = value.ticks ?? value.tickLabels?.map(([position]) => position) ?? counts;
  if (candidates === undefined) return undefined;
  if (value.finite === true) return [...candidates];
  const stride = Math.max(1, Math.ceil(candidates.length / Math.max(2, Math.floor(width / 105))));
  return candidates.filter((_, index) => index % stride === 0 || index === candidates.length - 1);
}
function shortLabel(label: string, length: number): string {
  return label.length > length
    ? `${label.slice(0, Math.ceil((length - 1) / 2))}…${label.slice(-Math.floor((length - 1) / 2))}`
    : label;
}
function tickLabelLength(value: StatisticsAxis, side: 'x' | 'y', width: number): number {
  const slots = value.type === 'band' && side === 'x' ? value.categories.length : 2;
  return Math.max(4, Math.min(24, Math.floor(width / slots / 9)));
}
function axisTicks(
  value: StatisticsAxis,
  width: number,
  side: 'x' | 'y',
): { values?: readonly Value[]; count?: number } {
  if (value.finite === true && value.type === 'band') return { values: value.categories };
  const candidates = tickCandidates(value, width);
  return candidates === undefined
    ? { count: side === 'x' ? Math.max(2, Math.floor(width / 105)) : 4 }
    : { values: candidates };
}
function axisPolicy(
  value: StatisticsAxis,
  width: number,
  side: 'x' | 'y',
  compact = false,
): Exclude<ChartPositionScaleOptions<Value>['axis'], false | undefined> {
  const labels = new Map<string | number, string>(value.tickLabels ?? []);
  const unit =
    value.type === 'number'
      ? ({ count: '', days: ` ${uiFragment('statsDayUnit')}`, minutes: uiFragment('min') }[
          value.unit ?? ''
        ] ?? value.unit)
      : '';
  return {
    line: false,
    ...(value.label === '' ? {} : { label: { text: value.label, fontSize: 11, fill: MUTED } }),
    ticks: {
      size: 0,
      ...axisTicks(value, width, side),
      format: (tick) => {
        const label =
          labels.get(tick) ?? (typeof tick === 'number' ? statisticsNumber(tick, unit) : tick);
        return value.type === 'band' && label.length > 24
          ? shortLabel(label, tickLabelLength(value, side, width))
          : label;
      },
    },
    tickLabels: {
      fontSize: 11,
      opacity: 1,
      thin: value.finite === true ? false : { minGap: 9, priority: 'ends' },
      ...(compact && side === 'x' ? { rotate: -75, anchor: 'end' as const } : {}),
    },
  };
}
function timelineDayLabel(label: string): string {
  const date = new Date(`${label.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return label;
  const weekday = [
      uiText('sun'),
      uiText('mon'),
      uiText('tue'),
      uiText('wed'),
      uiText('thu'),
      uiText('fri'),
      uiText('sat'),
    ][date.getUTCDay()],
    detail = label.slice(13);
  let status = detail;
  if (detail === uiText('outsidePeriod')) status = uiText('outside');
  else if (detail === uiText('notYetElapsed')) status = uiText('future');
  else if (detail.endsWith(uiFragment('min')))
    status = statisticsNumber(
      Number(detail.slice(0, -uiFragment('min').length)),
      uiFragment('min'),
    );
  return `${weekday ?? ''} ${date.getUTCDate()} · ${status}`;
}
function timelineDayAxis(
  value: StatisticsAxis,
): Exclude<ChartPositionScaleOptions<Value>['axis'], false | undefined> {
  const labels = new Map<string | number, string>(value.tickLabels ?? []),
    positions =
      value.type === 'band'
        ? value.categories
        : (value.tickLabels?.map(([position]) => position) ?? []);
  return {
    line: false,
    ticks: {
      size: 0,
      values: positions,
      format: (tick) => timelineDayLabel(labels.get(tick) ?? String(tick)),
    },
    tickLabels: { fontSize: 11, opacity: 1, thin: false },
  };
}
function reverseY(model: StatisticsChartModel): boolean {
  return model.kind === 'network' || (model.kind === 'timeline' && model.y.type === 'number');
}
function hiddenAxis(model: StatisticsChartModel): boolean {
  return model.kind === 'network' || model.rowViewport === true;
}
function axis(
  model: StatisticsChartModel,
  side: 'x' | 'y',
  width: number,
  finite: FiniteLabels | undefined,
): ChartPositionScaleOptions<Value> {
  const hidden = model.kind === 'network',
    policy =
      model.kind === 'timeline' && side === 'y'
        ? timelineDayAxis(model.y)
        : axisPolicy(model[side], width, side, compactFinite(finite, width));
  const grid = !hidden && model[side].type === 'number' && model.kind !== 'heatmap' && side === 'y';
  return {
    scale: positionScale(model, side),
    reverse: reverseY(model) && side === 'y',
    grid: grid ? { stroke: 'var(--background-modifier-border)', strokeOpacity: 0.55 } : false,
    axis: hiddenAxis(model) ? false : policy,
  };
}
function seriesMarks(
  model: StatisticsChartModel,
  namedNetworkNodes?: ReadonlySet<string>,
): RenderMark[] {
  const result: RenderMark[] = [];
  const series = [...model.series];
  if (model.marks.some((mark) => mark.series === undefined))
    series.push({ key: '', label: '', tone: 'accent' });
  for (const item of series) {
    const rows = model.marks.filter((mark) => (mark.series ?? '') === item.key);
    if (rows.length === 0) continue;
    result.push(seriesMark(model, item, rows, namedNetworkNodes));
  }
  return result;
}
function seriesMark(
  model: StatisticsChartModel,
  item: StatisticsChartModel['series'][number],
  rows: readonly StatisticsMark[],
  namedNetworkNodes?: ReadonlySet<string>,
): RenderMark {
  const paint = statisticsSeriesPaint(item, model.series),
    opacity = statisticsSeriesOpacity(item);
  if (model.kind === 'bars' && model.x.type === 'number' && model.y.type === 'band')
    return rect(rows, {
      id: `bars:${item.key}`,
      x1: (mark) => number(mark, 'x'),
      x2: (mark) => mark.x2 ?? number(mark, 'x'),
      y: 'y',
      key: 'key',
      fill: paint,
      fillOpacity: opacity,
      inset: 0,
    });
  if (model.kind === 'bars')
    return barY(rows, {
      id: `bars:${item.key}`,
      x: 'x',
      y1: (mark) => mark.y2 ?? 0,
      y2: (mark) => number(mark, 'y'),
      key: 'key',
      fill: paint,
      fillOpacity: opacity,
      inset: 0,
      stroke: (mark) => (mark.selected === true ? FOREGROUND : 'none'),
      strokeWidth: 1.5,
      maxThickness: 42,
    });
  if (model.kind === 'lines')
    return lineY(rows, {
      id: `lines:${item.key}`,
      x: 'x',
      y: (mark) => number(mark, 'y'),
      key: 'key',
      stroke: paint,
      strokeOpacity: opacity,
      strokeWidth: 2,
      points: true,
    });
  const radius =
    model.kind === 'network'
      ? (mark: StatisticsMark) => networkRadius(mark, model.marks.length, namedNetworkNodes)
      : (mark: StatisticsMark) => Math.min(10, 4 + Math.log2(Math.max(1, mark.weight ?? 1)));
  return dot(rows, {
    id: `points:${item.key}`,
    x: 'x',
    y: 'y',
    key: 'key',
    fill: paint,
    fillOpacity: opacity,
    r: radius,
    stroke: BACKGROUND,
    strokeWidth: 1.5,
  });
}
function networkRadius(mark: StatisticsMark, count: number, named?: ReadonlySet<string>): number {
  return count > 16 && named?.has(mark.key) !== true && mark.series !== 'focus' ? 3 : 7;
}
function heatBucket(mark: StatisticsMark, maximum: number): string {
  if (mark.state !== undefined && mark.state !== 'measured') return mark.state;
  const fraction = maximum > 0 ? (mark.weight ?? 0) / maximum : 0;
  if (fraction === 0) return 'zero';
  if (fraction < 0.34) return 'low';
  return fraction < 0.67 ? 'medium' : 'high';
}
function heatMarks(model: StatisticsChartModel): RenderMark[] {
  const maximum =
    model.intensityScale?.domain[1] ?? Math.max(0, ...model.marks.map((mark) => mark.weight ?? 0));
  const buckets = ['unknown', 'immature', 'unavailable', 'zero', 'low', 'medium', 'high'] as const;
  const result: RenderMark[] = [];
  for (let i = 0; i < buckets.length; i++) {
    const rows = model.marks.filter((mark) => heatBucket(mark, maximum) === buckets[i]);
    if (rows.length > 0)
      result.push(
        cell(rows, {
          id: `cells:${buckets[i]}`,
          x: 'x',
          y: 'y',
          key: 'key',
          fill: statisticsIntensityPaint(buckets[i] ?? 'high'),
          stroke: 'var(--background-modifier-border)',
          strokeWidth: 0.6,
          inset: 1,
          radius: 2,
        }),
      );
  }
  // Patterns are already dense at 24 columns; only smaller matrices carry direct values.
  if (new Set(model.marks.map((mark) => mark.x)).size <= 8)
    result.push(
      decorative(
        text(model.marks, {
          id: 'cell-labels',
          x: 'x',
          y: 'y',
          key: 'key',
          anchor: 'middle',
          fontSize: 11,
          fill: FOREGROUND,
          text: (mark) =>
            mark.displayText ??
            (mark.state !== undefined && mark.state !== 'measured'
              ? '—'
              : statisticsNumber(mark.weight ?? 0)),
        }),
      ),
    );
  return result;
}
function timelineRows(model: StatisticsChartModel): StatisticsMark[] {
  return model.marks.flatMap((mark) =>
    mark.clockRanges === undefined
      ? [mark]
      : mark.clockRanges.map((range, index) => ({
          ...mark,
          key: `${mark.key}:clock:${index}`,
          x: range.localStartMinutes,
          x2: range.localEndMinutes,
        })),
  );
}
/** Pack bounded clock intervals so simultaneous records remain separate selectable marks. */
function timelineLayout(model: StatisticsChartModel): StatisticsChartModel {
  if (model.kind !== 'timeline' || model.layout === 'density') return model;
  const rows = timelineRows(model);
  if (model.y.type !== 'band') return { ...model, marks: rows };
  const marks: StatisticsMark[] = [],
    ticks: Array<readonly [number, string]> = [];
  const labels = new Map(model.y.tickLabels);
  let base = 0;
  for (const day of model.y.categories) {
    const ends: number[] = [];
    const values = rows
      .filter((mark) => mark.y === day)
      .sort((a, b) => number(a, 'x') - number(b, 'x'));
    for (const mark of values) {
      let slot = ends.findIndex((end) => end <= number(mark, 'x'));
      if (slot < 0) slot = ends.length;
      ends[slot] = mark.x2 ?? number(mark, 'x');
      marks.push({ ...mark, y: base + slot + 0.1, y2: base + slot + 0.9 });
    }
    const lanes = Math.max(2, ends.length);
    ticks.push([base + lanes / 2, labels.get(day) ?? day]);
    base += lanes + 0.5;
  }
  return {
    ...model,
    marks,
    y: { type: 'number', label: model.y.label, domain: [0, base], tickLabels: ticks },
  };
}
function timelineMarks(model: StatisticsChartModel): RenderMark[] {
  if (model.layout === 'density') return densityMarks(model);
  const rows = model.marks;
  const series = [...model.series];
  if (rows.some((mark) => mark.series === undefined))
    series.push({ key: '', label: '', tone: 'accent' });
  return series.flatMap((item) => {
    const values = rows.filter((mark) => (mark.series ?? '') === item.key);
    return values.length === 0
      ? []
      : [
          rect(values, {
            id: `intervals:${item.key}`,
            x1: 'x',
            x2: 'x2',
            x: (mark) => (number(mark, 'x') + (mark.x2 ?? number(mark, 'x'))) / 2,
            y1: 'y',
            y2: 'y2',
            y: (mark) => (number(mark, 'y') + (mark.y2 ?? number(mark, 'y'))) / 2,
            key: 'key',
            fill: statisticsSeriesPaint(item, model.series),
            fillOpacity: 0.8,
            radius: 2,
            inset: 0,
          }),
        ];
  });
}
function densityMarks(model: StatisticsChartModel): RenderMark[] {
  const rows = model.kind === 'timeline' ? timelineRows(model) : model.marks;
  const maximum =
    model.intensityScale?.domain[1] ?? Math.max(0, ...rows.map((mark) => mark.weight ?? 0));
  const paints = ['zero', 'low', 'medium', 'high'] as const;
  const series =
    model.kind === 'scatter' && rows.some((mark) => mark.series !== undefined)
      ? model.series
      : [undefined];
  return series.flatMap((item) =>
    paints.flatMap((bucket) => {
      const values = rows.filter(
        (mark) =>
          heatBucket(mark, maximum) === bucket && (item === undefined || mark.series === item.key),
      );
      return values.length === 0
        ? []
        : [
            rect(values, {
              id: `density:${item?.key ?? ''}:${bucket}`,
              x1: 'x',
              x2: 'x2',
              x: (mark) => (number(mark, 'x') + (mark.x2 ?? number(mark, 'x'))) / 2,
              ...(model.kind === 'timeline'
                ? { y: 'y' as const }
                : { y1: 'y' as const, y2: 'y2' as const }),
              key: 'key',
              fill: statisticsIntensityPaint(bucket),
              stroke: item === undefined ? 'none' : statisticsSeriesPaint(item, model.series),
              strokeWidth: item === undefined ? 0 : 1.5,
              radius: 2,
              inset: 0,
            }),
          ];
    }),
  );
}
function networkLabels(model: StatisticsChartModel): readonly StatisticsMark[] {
  if (model.marks.length <= 16) return model.marks;
  const focus = model.marks.find((mark) => mark.series === 'focus');
  if (focus === undefined) return [];
  const edges = model.edges ?? [];
  const direct = new Set(edges.filter((edge) => edge.from === focus.key).map((edge) => edge.to));
  const coPrerequisites = new Set(
    edges.filter((edge) => edge.from !== focus.key && direct.has(edge.to)).map((edge) => edge.from),
  );
  return [focus, ...model.marks.filter((mark) => coPrerequisites.has(mark.key)).slice(0, 7)];
}
function networkMarks(model: StatisticsChartModel, width: number, height: number): RenderMark[] {
  const nodes = new Map(model.marks.map((mark) => [mark.key, mark]));
  const labels = networkLabels(model);
  const edges: StatisticsMark[] = [];
  // Each label points into the viewport from its node. Budget one em per character,
  // including the ellipsis, within that viewport half at constrained widths.
  const labelLength = Math.max(1, Math.min(24, Math.floor((width / 2 - 4) / 11)));
  for (const [index, edge] of (model.edges ?? []).entries()) {
    const from = nodes.get(edge.from),
      to = nodes.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const end = arrowEnd(from, to, model, { width, height });
    edges.push({
      key: `edge:${index}`,
      x: from.x,
      y: from.y,
      x2: end.x,
      y2: end.y,
      selectionId: edge.selectionId,
      label: `${from.label ?? from.key} → ${to.label ?? to.key}`,
    });
  }
  return [
    arrow(edges, {
      id: 'dependency-arrows',
      x1: 'x',
      y1: 'y',
      x2: 'x2',
      y2: 'y2',
      key: 'key',
      stroke: MUTED,
      strokeWidth: 1.5,
      headLength: 10,
    }),
    ...seriesMarks(model, new Set(labels.map((mark) => mark.key))),
    decorative(
      text(labels, {
        id: 'node-labels',
        x: 'x',
        y: 'y',
        key: 'key',
        text: (mark) => shortLabel(mark.label ?? '', labelLength),
        anchor: (mark) =>
          model.x.type === 'number' &&
          number(mark, 'x') > (model.x.domain[0] + model.x.domain[1]) / 2
            ? 'end'
            : 'start',
        dy: -16,
        fontSize: 11,
        fill: FOREGROUND,
      }),
    ),
  ];
}
function arrowEnd(
  from: StatisticsMark,
  to: StatisticsMark,
  model: StatisticsChartModel,
  size: { width: number; height: number },
): { x: number; y: number } {
  if (model.x.type !== 'number' || model.y.type !== 'number')
    throw new Error('Statistics network requires numeric axes');
  const dx = number(to, 'x') - number(from, 'x'),
    dy = number(to, 'y') - number(from, 'y');
  const length = Math.hypot(
    (dx * (size.width - NETWORK_MARGIN.left - NETWORK_MARGIN.right)) /
      (model.x.domain[1] - model.x.domain[0]),
    (dy * (size.height - NETWORK_MARGIN.top - NETWORK_MARGIN.bottom)) /
      (model.y.domain[1] - model.y.domain[0]),
  );
  // Keep the arrowhead outside the seven-pixel node and its stroke. This is display geometry;
  // source endpoints/topology and edge evidence remain unchanged.
  const inset = length > 0 ? Math.min(0.4, 8 / length) : 0;
  return { x: number(to, 'x') - dx * inset, y: number(to, 'y') - dy * inset };
}
function marks(model: StatisticsChartModel, width: number, height: number): RenderMark[] {
  let result: RenderMark[];
  if (model.kind === 'heatmap') result = heatMarks(model);
  else if (model.kind === 'timeline') result = timelineMarks(model);
  else if (model.kind === 'network') result = networkMarks(model, width, height);
  else if (model.kind === 'scatter' && model.layout === 'density') result = densityMarks(model);
  else result = seriesMarks(model);
  if (model.layout === 'diverging')
    result.push(decorative(ruleY([0], { id: 'zero', stroke: MUTED, strokeWidth: 1 })));
  for (const [index, guide] of (model.guides ?? []).entries())
    result.push(
      decorative(
        guide.axis === 'x'
          ? ruleX([guide.value], { id: `guide:${index}`, stroke: MUTED, strokeDasharray: '3 3' })
          : ruleY([guide.value], { id: `guide:${index}`, stroke: MUTED, strokeDasharray: '3 3' }),
      ),
      guideLabel(model, guide, index),
    );
  return result;
}
function guideLabel(
  model: StatisticsChartModel,
  guide: NonNullable<StatisticsChartModel['guides']>[number],
  index: number,
): RenderMark {
  const leading = (value: StatisticsAxis): Value =>
    value.type === 'band' ? (value.categories[0] ?? '') : value.domain[0];
  const trailing = (value: StatisticsAxis): Value =>
    value.type === 'band' ? (value.categories[0] ?? '') : value.domain[1];
  return decorative(
    text<StatisticsMark, 'x', 'y'>(
      [
        {
          key: `guide-label:${index}`,
          x: guide.axis === 'x' ? guide.value : leading(model.x),
          y: guide.axis === 'y' ? guide.value : trailing(model.y),
          label: guide.label,
        },
      ],
      {
        id: `guide-label:${index}`,
        x: 'x',
        y: 'y',
        key: 'key',
        text: 'label',
        fill: MUTED,
        fontSize: 11,
        anchor: 'start',
        dx: 4,
        dy: guide.axis === 'x' && model.y.type === 'number' ? 12 : -4,
      },
    ),
  );
}
function acquireChart(
  host: HTMLElement,
  options: HostOptions,
  onFailure: () => void,
): ReturnType<typeof mountChart<StatisticsMark, Value, Value>> {
  const emptyMarks: RenderMark[] = [];
  // Acquire a disposable host before rendering user-derived coordinates: the pinned host
  // registers listeners before its first render and cannot return a handle when that throws.
  const chart = mountChart(host, {
    ...options,
    definition: defineChart({
      marks: emptyMarks,
      scales: {
        x: { scale: scaleLinear().domain([0, 1]), axis: false },
        y: { scale: scaleLinear().domain([0, 1]), axis: false },
      },
      focus: false,
      svgAnimation: false,
    }),
  });
  try {
    chart.update(options);
  } catch (error) {
    onFailure();
    chart.destroy();
    throw error;
  }
  return chart;
}

function tooltipRow(row: { label: string; value: string }): { label: string; value: string } {
  // The pinned engine wraps labels, but keeps values on one line. Prose and clock
  // ranges remain complete in its flexible label column, without cascade overrides.
  if (
    row.label === uiText('reading') ||
    row.label === uiText('clockRange') ||
    row.value.length > 24
  )
    return { label: `${row.label}: ${row.value}`, value: '' };
  return row;
}

function tooltipOptions(
  model: StatisticsChartModel,
): ChartTooltipInput<StatisticsMark, Value, Value, 'dom'> {
  return {
    use: tooltip,
    className: 'abyss-statistics-tooltip',
    motion: false,
    portal,
    placement: ['top', 'right', 'left', 'bottom'],
    content: (points) => {
      const point = points[0];
      if (point === undefined) return { rows: [] };
      const content = statisticsMarkContent(point.datum, model);
      return { ...content, rows: content.rows.map(tooltipRow) };
    },
  };
}

function chartDescription(model: StatisticsChartModel): string {
  if (model.activation === 'week') return uiText('useArrowKeysToInspectWeeksEnter');
  if (model.id === 'dependency-rank') return uiText('useArrowKeysToInspectPrerequisitesEnter');
  return model.rowViewport === true
    ? uiText('useArrowKeysToInspectGroupsEnter')
    : uiText('useArrowKeysToInspectMarksEnter');
}

function chartDefinition(
  model: StatisticsChartModel,
  finite: FiniteLabels | undefined,
): HostOptions['definition'] {
  return defineChart({
    chart: ({ width, height }) => ({
      marks: marks(model, width, height),
      scales: { x: axis(model, 'x', width, finite), y: axis(model, 'y', width, finite) },
      theme: {
        foreground: FOREGROUND,
        muted: MUTED,
        grid: 'var(--background-modifier-border)',
        background: BACKGROUND,
        palette: [ACCENT],
      },
      clip: model.rowViewport !== true && model.kind !== 'network' && model.kind !== 'scatter',
      ...chartMargin(model, finiteBottom(finite, width)),
    }),
    focus: 'nearest',
    focusRing: { fill: BACKGROUND, radius: 6, strokeWidth: 2 },
    svgAnimation: false,
    tooltip: tooltipOptions(model),
  });
}

/** The sole engine boundary; the owning mode drives data/theme updates and handles failures. */
export class TanStackStatisticsChart implements StatisticsChartRenderer {
  mount(
    host: HTMLElement,
    initial: StatisticsChartModel,
    onSelect: (selectionId: string) => void,
  ): StatisticsChartHandle {
    const document = host.ownerDocument;
    host.dataset['statisticsChartId'] = initial.id;
    if (document.defaultView === null)
      throw new Error('Statistics charts require an owning window');
    const idPrefix = `abyss-statistics-${document.defaultView.crypto.randomUUID()}`;
    let generation = 0,
      destroyed = false;
    const options = (input: StatisticsChartModel): HostOptions => {
      const model = timelineLayout(input),
        epoch = ++generation;
      host.classList.toggle(
        'abyss-statistics-chart-surface--categories',
        model.x.finite === true && model.x.type === 'band' && model.x.categories.length > 10,
      );
      const finite = finiteLabels(host, model),
        bottom = finiteBottom(finite, measuredWidth(host));
      host.setAttribute('role', 'group');
      host.setAttribute('aria-label', model.accessibleLabel);
      const selections = new Set(
        [...model.marks, ...(model.edges ?? [])].flatMap((mark) =>
          mark.selectionId === undefined ? [] : [mark.selectionId],
        ),
      );
      return {
        definition: chartDefinition(model, finite),
        idPrefix,
        height: height(model, bottom),
        initialWidth: measuredWidth(host),
        ariaLabel: '',
        ariaDescription: chartDescription(model),
        className: 'abyss-statistics-chart-svg',
        onSelect: (point) => {
          const id = point?.datum.selectionId;
          if (
            !destroyed &&
            generation === epoch &&
            host.closest('[inert]') === null &&
            id !== undefined &&
            selections.has(id)
          )
            onSelect(id);
        },
      };
    };
    const chart = acquireChart(host, options(initial), () => {
      destroyed = true;
    });
    return {
      update: (model) => {
        if (destroyed) return;
        if (host.ownerDocument !== document)
          throw new Error('Statistics chart owner document changed; remount required');
        chart.update(options(model));
      },
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        chart.destroy();
      },
    };
  }
}
