import { uiFragment, uiText } from '../../languages/messages';
import type {
  StatisticsChartModel,
  StatisticsSection,
  StatisticsViewModel,
} from '../../statistics';
import type { StatisticsChartRenderer } from './StatisticsChart';
import { StatisticsCharts } from './StatisticsCharts';
import { statisticsButton } from './StatisticsControls';
import {
  statisticsIntensityPaint,
  statisticsMinutes,
  statisticsNumber,
  statisticsSeriesOpacity,
  statisticsSeriesPaint,
} from './statisticsFormat';
/** Owns keyed section surfaces. A cached model does not update its engine mounts. */
export class StatisticsSections {
  private readonly sections_abyssPrivate = new Map<
    string,
    { element: HTMLElement; charts: StatisticsCharts; model: StatisticsSection }
  >();
  constructor(
    private readonly host_abyssPrivate: HTMLElement,
    private readonly renderer_abyssPrivate: StatisticsChartRenderer,
    private readonly select_abyssPrivate: (id: string) => void,
    private readonly rowOptions_abyssPrivate: {
      positions?: Map<string, number>;
      onFailure?: (error: unknown) => void;
    } = {},
  ) {}
  update(view: StatisticsViewModel): void {
    for (const section of this.sections_abyssPrivate.values()) section.charts.rememberRowScroll();
    const rowPositions = new Map(this.rowOptions_abyssPrivate.positions);
    const staging = this.host_abyssPrivate.createDiv({ cls: 'abyss-statistics-staging' });
    staging.classList.toggle('abyss-statistics-content--rhythm', view.view === 'rhythm');
    staging.inert = true;
    staging.setAttribute('inert', '');
    staging.setAttribute('aria-hidden', 'true');
    try {
      const staged = this.stage_abyssPrivate(view, staging);
      this.host_abyssPrivate.classList.toggle(
        'abyss-statistics-content--rhythm',
        view.view === 'rhythm',
      );
      for (const [key, section] of this.sections_abyssPrivate)
        if (staged.has(key) || !view.sections.some((model) => model.id === key)) {
          section.charts.destroy();
          section.element.remove();
          this.sections_abyssPrivate.delete(key);
        }
      for (const [key, section] of staged) this.sections_abyssPrivate.set(key, section);
      for (const model of view.sections) {
        const section = this.sections_abyssPrivate.get(model.id);
        if (section !== undefined) {
          this.host_abyssPrivate.append(section.element);
          section.charts.restoreRowScroll();
        }
      }
    } catch (error) {
      this.restoreRowPositions_abyssPrivate(rowPositions);
      throw error;
    } finally {
      staging.remove();
    }
  }
  private restoreRowPositions_abyssPrivate(previous: ReadonlyMap<string, number>): void {
    const positions = this.rowOptions_abyssPrivate.positions;
    if (positions === undefined) return;
    positions.clear();
    for (const [key, value] of previous) positions.set(key, value);
  }
  private stage_abyssPrivate(
    view: StatisticsViewModel,
    staging: HTMLElement,
  ): Map<string, { element: HTMLElement; charts: StatisticsCharts; model: StatisticsSection }> {
    const staged = new Map<
      string,
      { element: HTMLElement; charts: StatisticsCharts; model: StatisticsSection }
    >();
    try {
      for (const model of view.sections) {
        if (this.sections_abyssPrivate.get(model.id)?.model === model) {
          staging.createEl('section', { cls: 'abyss-statistics-section' });
          continue;
        }
        const section = this.build_abyssPrivate(model, staging);
        staged.set(model.id, section);
      }
    } catch (error) {
      for (const section of staged.values()) {
        section.charts.destroy();
        section.element.remove();
      }
      throw error;
    }
    return staged;
  }
  private build_abyssPrivate(
    model: StatisticsSection,
    staging: HTMLElement,
  ): {
    element: HTMLElement;
    charts: StatisticsCharts;
    model: StatisticsSection;
  } {
    const element = staging.createEl('section', { cls: 'abyss-statistics-section' });
    const heading = element.createDiv({ cls: 'abyss-statistics-section-heading' });
    heading.createEl('h3', { text: model.title });
    if (model.reading !== undefined)
      heading.createDiv({ cls: 'abyss-statistics-context', text: model.reading });
    this.legend_abyssPrivate(element, model);
    const chartHost = element.createDiv();
    const allocation = model.id === 'allocation';
    chartHost.classList.toggle('abyss-statistics-allocation-plot', allocation);
    const charts = new StatisticsCharts(
      chartHost,
      this.renderer_abyssPrivate,
      this.select_abyssPrivate,
      {
        ...this.rowOptions_abyssPrivate,
        decorate: (figure, chart) => {
          this.intensityChart_abyssPrivate(figure, chart);
        },
      },
    );
    try {
      charts.update(model.charts);
    } catch (error) {
      charts.destroy();
      element.remove();
      throw error;
    }
    for (const chart of model.charts)
      if (chart.marks.length === 0 && chart.kind !== 'timeline' && chart.emptyMessage === undefined)
        this.intensityChart_abyssPrivate(element, chart);
    this.metrics_abyssPrivate(element, model);
    this.empty_abyssPrivate(element, chartHost, model);
    return { element, charts, model };
  }
  private empty_abyssPrivate(
    element: HTMLElement,
    chartHost: HTMLElement,
    model: StatisticsSection,
  ): void {
    const allocation =
      model.id === 'allocation' && model.charts.every((chart) => chart.marks.length === 0);
    if (
      model.emptyMessage !== undefined ||
      (model.charts.length > 0 &&
        model.charts.every((chart) => chart.marks.length === 0 && chart.emptyMessage === undefined))
    )
      (allocation ? chartHost : element).createDiv({
        cls: allocation
          ? 'abyss-statistics-context abyss-statistics-allocation-empty-plot'
          : 'abyss-statistics-context',
        text: model.emptyMessage ?? uiText('noEligibleRecordsInThisSelection'),
      });
  }
  private metrics_abyssPrivate(element: HTMLElement, model: StatisticsSection): void {
    const metrics = element.createDiv({ cls: 'abyss-statistics-metrics' });
    for (const metric of model.metrics.filter((value) => value.role !== 'coverage')) {
      const format = metric.unit === 'minutes' ? statisticsMinutes : statisticsNumber;
      const value = metric.value === null ? uiText('unavailable') : format(metric.value);
      const item =
        metric.selectionId === undefined
          ? metrics.createDiv({ cls: 'abyss-statistics-metric' })
          : metrics.createEl('button', {
              cls: 'abyss-statistics-metric',
              attr: { type: 'button' },
            });
      item.createSpan({
        cls: 'abyss-statistics-metric-value',
        text: `${value}${metricUnit(metric.unit, metric.value)}`,
      });
      item.createSpan({ cls: 'abyss-statistics-metric-label', text: metric.label });
      const id = metric.selectionId;
      if (id !== undefined)
        item.addEventListener('click', () => {
          this.select_abyssPrivate(id);
        });
    }
  }
  private legend_abyssPrivate(element: HTMLElement, model: StatisticsSection): void {
    const peers =
      model.legend.length > 0
        ? model.legend
        : [
            ...new Map(
              model.charts
                .flatMap((chart) => (chart.series.length > 1 ? chart.series : []))
                .map((series) => [series.key, series]),
            ).values(),
          ];
    if (peers.length <= 1) return;
    {
      const legend = element.createDiv({
        cls: 'abyss-statistics-legend',
        attr: { 'aria-label': uiText('chartKey') },
      });
      for (const item of peers) {
        const selectionId = 'selectionId' in item ? item.selectionId : undefined;
        const label =
          'value' in item ? `${item.label} · ${statisticsNumber(item.value ?? 0)}` : item.label;
        const entry =
          selectionId === undefined
            ? legend.createSpan({ text: label })
            : statisticsButton(legend, label, () => {
                this.select_abyssPrivate(selectionId);
              });
        const swatch = entry.createSpan({ cls: 'abyss-statistics-swatch' });
        entry.prepend(swatch);
        setStatisticsKey(swatch, 'paint', statisticsSeriesPaint(item, peers));
        setStatisticsKey(swatch, 'opacity', String(statisticsSeriesOpacity(item)));
      }
    }
  }
  private intensityChart_abyssPrivate(element: HTMLElement, chart: StatisticsChartModel): void {
    const scale = chart.intensityScale;
    if (scale === undefined) return;
    const unit = intensityUnit(scale.unit);
    const key = element.createDiv({
      cls: 'abyss-statistics-intensity',
      attr: { 'aria-label': unit },
    });
    key.createSpan({ text: unit });
    const max = scale.domain[1];
    const labels = [
      '0',
      `>0-<${statisticsNumber(max * 0.34)}`,
      `${statisticsNumber(max * 0.34)}-<${statisticsNumber(max * 0.67)}`,
      `${statisticsNumber(max * 0.67)}-${statisticsNumber(max)}`,
    ];
    for (const [index, level] of (max > 0
      ? (['zero', 'low', 'medium', 'high'] as const)
      : (['zero'] as const)
    ).entries()) {
      const item = key.createSpan({
          text: ['0', '', '', statisticsNumber(max)][index] ?? '',
          attr: { 'aria-label': labels[index] ?? '', title: labels[index] ?? '' },
        }),
        swatch = item.createSpan({ cls: 'abyss-statistics-swatch' });
      item.prepend(swatch);
      setStatisticsKey(swatch, 'paint', statisticsIntensityPaint(level));
    }
    for (const [level, label] of [
      ['immature', uiText('notYetObservable')],
      ['unknown', uiText('unknownTiming')],
      ['unavailable', uiText('noElapsedExposure')],
    ] as const)
      if (chart.marks.some((mark) => mark.state === level)) {
        const item = key.createSpan({ text: label }),
          swatch = item.createSpan({ cls: 'abyss-statistics-swatch' });
        item.prepend(swatch);
        setStatisticsKey(swatch, 'paint', statisticsIntensityPaint(level));
      }
  }
  destroy(): void {
    for (const section of this.sections_abyssPrivate.values()) section.charts.rememberRowScroll();
    for (const section of this.sections_abyssPrivate.values()) section.charts.destroy();
    this.sections_abyssPrivate.clear();
    this.host_abyssPrivate.empty();
  }
}

function setStatisticsKey(element: HTMLElement, key: 'paint' | 'opacity', value: string): void {
  element.style.setProperty(`--abyss-statistics-key-${key}`, value);
}

function metricUnit(unit: string | undefined, value: number | null): string {
  if (value === null) return '';
  if (unit === 'minutes') return uiFragment('min');
  if (unit !== 'days') return '';
  return value === 1 ? uiFragment('dayLabel') : uiFragment('days');
}

function intensityUnit(unit: string): string {
  if (unit === 'tasks') return uiFragment('tasks');
  if (unit === 'recorded minutes') return uiFragment('statsRecordedMinutes');
  if (unit === 'mean minutes per elapsed hour') return uiFragment('statsMean');
  return unit;
}
