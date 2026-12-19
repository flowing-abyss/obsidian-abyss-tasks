import { afterEach, expect, it } from 'vitest';
import ru from '../i18n/ru.json';
import zh from '../i18n/zh.json';
import { AppState } from '../src/app/AppState';
import { setMessages, uiText } from '../src/languages/messages';
import { StatisticsMode } from '../src/panels/statistics/StatisticsMode';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import {
  prepareStatisticsDataset,
  StatisticsSession,
  type StatisticsChartModel,
} from '../src/statistics';
import { createAppWithFiles, deferred, expectDefined } from './helpers';
import { date, request, source, task, utc, work } from './helpers/statisticsFixtures';

afterEach(() => {
  setMessages(undefined);
});

it('refreshes the mounted header, period, scope and cached charts when the language changes', async () => {
  const snapshot = source([task('Tasks', { planning: { created: date('2026-10-04') } })]);
  const host = document.body.createDiv();
  const first = deferred<void>(),
    second = deferred<void>();
  const renders = [first, second];
  const charts = new Map<string, StatisticsChartModel>();
  const mode = new StatisticsMode({
    app: await createAppWithFiles({}),
    state: new AppState(),
    settings: structuredClone(DEFAULT_SETTINGS),
    projects: { list: () => [], onUpdate: () => () => {}, whenSettled: async () => {} },
    source: {
      readStatistics: () => snapshot,
      subscribeStatistics: () => () => {},
      whenStatisticsSettled: async () => {},
      refreshStatistics: async () => {},
      isStatisticsCurrent: (value) => value === snapshot,
    },
    renderer: {
      mount: (_, chart) => {
        charts.set(chart.id, chart);
        return {
          update: (next) => {
            charts.set(next.id, next);
          },
          destroy: () => {},
        };
      },
    },
    context: () => ({ nowMs: request().nowMs, offsetAt: utc }),
    host: {
      renderComplete: () => {
        renders.shift()?.resolve();
      },
      renderNode: () => ({ destroy: () => {} }),
      select: () => {},
      openSource: async () => {},
    },
  });
  try {
    setMessages(ru);
    mode.render(host);
    await first.promise;
    expect(host.querySelector('h2')?.textContent).toBe('Ритм');
    const original = expectDefined(charts.get('rhythm'));
    expectDefined(host.querySelector('select')).focus();
    setMessages(zh);

    mode.render(host);
    await second.promise;
    expect(host.querySelector('h2')?.textContent).toBe('节奏');
    const period = expectDefined(host.querySelector('select'));
    expect(period.getAttribute('aria-label')).toBe('时段');
    expect(period.selectedOptions[0]?.textContent).toBe('本周');
    expect(document.activeElement).toBe(period);
    expect(host.querySelector('.abyss-statistics-context')?.textContent).toContain('整个仓库');
    expect(host.querySelector('h3')?.textContent).toBe('任务日期记录');
    const chart = expectDefined(charts.get('rhythm'));
    expect(chart.y.label).toBe('任务');
    expect(chart.marks.map(({ selectionId, x, y }) => [selectionId, x, y])).toEqual(
      original.marks.map(({ selectionId, x, y }) => [selectionId, x, y]),
    );
  } finally {
    mode.destroy();
    host.remove();
  }
});

it('localizes a generated project label while preserving the same text in a real project name', async () => {
  const dataset = expectDefined(
    await prepareStatisticsDataset(
      source([task('A'), task('B')]),
      [{ path: 'A.md', name: 'No project' }],
      work,
    ),
  );
  setMessages(ru);
  const model = expectDefined(
    await new StatisticsSession(dataset, uiText).view(request({ view: 'allocation' }), work),
  );
  expect(model.chartActions.map(([, action]) => action.label)).toEqual([
    'No project',
    'Без проекта',
  ]);
});

it('keeps band coordinates distinct even when translated tick labels collide', async () => {
  const dataset = expectDefined(await prepareStatisticsDataset(source([task('A')]), [], work));
  setMessages({ ...zh, ui: { ...zh.ui, mon: '周日' } });
  const session = new StatisticsSession(dataset, uiText);
  const model = expectDefined(await session.view(request({ view: 'patterns' }), work));
  const chart = expectDefined(model.sections[0]?.charts[0]);
  expect(chart.marks[24]?.y).toBe('Mon');
  expect(chart.y.tickLabels).toContainEqual(['Mon', '周日']);
  expect(chart.y.tickLabels).toContainEqual(['Sun', '周日']);
});
