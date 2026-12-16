import { uiText } from '../../languages/messages';
import { projectCalendarDayOrdinal } from '../../projects/projectDateValue';
import type {
  ProjectTimelineAxisCell,
  ProjectTimelineAxisLayout,
} from '../../projects/projectTimelineAxis';
import type { ProjectTimelineWindow } from '../../projects/projectTimelineModel';
import type { ProjectTimelineScale } from '../../projects/projectTimelineSettings';

export const timelineScales = () =>
  [
    ['day', uiText('day')],
    ['week', uiText('week')],
    ['month', uiText('month')],
    ['quarter', uiText('quarter')],
    ['year', uiText('year')],
  ] as const;

interface TimelineRangeStateOffsets {
  readonly scrollLeft: number;
  readonly left: string;
  readonly right: string;
}

export function timelineRangeStateOffsets(
  left: number,
  maximum: number,
): TimelineRangeStateOffsets {
  return {
    scrollLeft: left,
    left: `${left + 10}px`,
    right: `${Math.max(0, maximum - left) + 10}px`,
  };
}

export function patchTimelineRangeStateOffsets(
  state: HTMLElement,
  offsets: TimelineRangeStateOffsets,
): void {
  state.style.setProperty('--abyss-project-timeline-range-state-left', offsets.left);
  state.style.setProperty('--abyss-project-timeline-range-state-right', offsets.right);
}

export function createTimelineRangeHandle(
  bar: HTMLElement,
  endpoint: 'start' | 'end',
): HTMLElement {
  const handle = bar.createSpan({
    cls: `abyss-project-timeline-handle is-${endpoint}`,
    attr: { 'data-timeline-part': endpoint, 'aria-hidden': 'true' },
  });
  handle.createSpan({ cls: 'abyss-project-timeline-grip' });
  return handle;
}

export function patchTimelineAxisCells(
  host: HTMLElement,
  cells: readonly ProjectTimelineAxisCell[],
  className: string,
): void {
  const retained = new Map(
    Array.from(host.querySelectorAll<HTMLElement>(':scope > span'), (element) => [
      element.dataset['startDay'],
      element,
    ]),
  );
  let cursor = host.firstElementChild;
  for (const cell of cells) {
    let element = retained.get(cell.startDay);
    if (element === undefined) {
      element = host.createSpan();
      element.dataset['startDay'] = cell.startDay;
    }
    element.dataset['endDay'] = cell.endDay;
    retained.delete(cell.startDay);
    if (element !== cursor) host.insertBefore(element, cursor);
    cursor = element.nextElementSibling;
    setPercent(element, 'left', cell.leftPercent);
    setPercent(element, 'width', cell.rightPercent - cell.leftPercent);
    element.className = className;
    element.toggleClass('is-today', cell.isToday);
    const labelHost =
      element.querySelector<HTMLElement>(':scope > .abyss-project-timeline-axis-label-content') ??
      element.createSpan({ cls: 'abyss-project-timeline-axis-label-content' });
    const cellWidth = Math.max(Number.EPSILON, cell.rightPercent - cell.leftPercent);
    setPercent(labelHost, 'left', ((cell.labelPercent - cell.leftPercent) / cellWidth) * 100);
    patchAxisLabel(labelHost, 'abyss-project-timeline-axis-label', cell.label);
    patchAxisLabel(labelHost, 'abyss-project-timeline-axis-secondary-label', cell.secondaryLabel);
  }
  for (const element of retained.values()) element.remove();
}

function setPercent(element: HTMLElement, property: 'left' | 'width', value: number): void {
  const percent = `${value}%`;
  if (element.style[property] !== percent) element.style[property] = percent;
}

function patchAxisLabel(host: HTMLElement, className: string, text: string | undefined): void {
  const existing = host.querySelector<HTMLElement>(`:scope > .${className}`);
  if (text === undefined) {
    existing?.remove();
    return;
  }
  const label = existing ?? host.createSpan({ cls: className });
  if (label.textContent !== text) label.textContent = text;
}

/** Each timeline owns one calendar slice; row-local references preserve row clipping and layering. */
export function createTimelineGrid(axis: HTMLElement): SVGSymbolElement {
  const source = axis.createSvg('svg', {
    cls: 'abyss-project-timeline-grid-source',
    attr: { width: '0', height: '0', 'aria-hidden': 'true' },
  });
  return source.createSvg('symbol', {
    cls: 'abyss-project-timeline-grid-definition',
    attr: {
      id: `abyss-timeline-grid-${axis.win.crypto.randomUUID()}`,
      preserveAspectRatio: 'none',
    },
  });
}

export function mountTimelineGrid(track: HTMLElement, grid: SVGSymbolElement): SVGUseElement {
  return track
    .createSvg('svg', {
      cls: 'abyss-project-timeline-grid',
      attr: { width: '100%', height: '100%', 'aria-hidden': 'true' },
    })
    .createSvg('use', { attr: { href: `#${grid.id}`, width: '100%', height: '100%' } });
}

export function patchTimelineGrid(
  grid: SVGSymbolElement,
  layout: ProjectTimelineAxisLayout,
  trackWidth: number,
): void {
  const viewBox = `0 0 ${trackWidth} 1`;
  if (grid.getAttribute('viewBox') !== viewBox) grid.setAttribute('viewBox', viewBox);
  // Each row instantiates the symbol. Group the one-pixel strips by their theme color.
  const strips = { minor: '', major: '' };
  for (const { leftPercent, weight } of layout.gridBoundaries) {
    strips[weight] += `M${(leftPercent * trackWidth) / 100} 0h1v1h-1Z`;
  }
  for (const weight of ['minor', 'major'] as const) {
    const existing = grid.querySelector(`path.is-${weight}`);
    if (strips[weight] === '') {
      existing?.remove();
      continue;
    }
    const path =
      existing ??
      grid.createSvg('path', { attr: { class: `abyss-project-timeline-gridline is-${weight}` } });
    if (path.getAttribute('d') !== strips[weight]) path.setAttribute('d', strips[weight]);
  }
}

export function createTimelineNavigation(
  host: HTMLElement,
  actions: {
    readonly scale: (scale: ProjectTimelineScale) => void;
  },
): Map<ProjectTimelineScale, HTMLButtonElement> {
  const navigation = host.createDiv({ cls: 'abyss-project-timeline-navigation' });
  const scales = navigation.createDiv({
    cls: 'abyss-scroll-hidden abyss-project-timeline-scale-control abyss-cal-view-switcher',
    attr: { role: 'group', 'aria-label': uiText('timelineScale') },
  });
  return new Map(
    timelineScales().map(([scale, label]) => {
      const button = scales.createEl('button', {
        cls: 'abyss-cal-view-btn',
        text: label,
        attr: { type: 'button' },
      });
      button.addEventListener('click', () => {
        actions.scale(scale);
      });
      return [scale, button];
    }),
  );
}

/** Header and row markers use the same civil-day position in every timeline. */
export function patchTimelineToday(
  host: HTMLElement,
  window: ProjectTimelineWindow,
  now: Date,
): void {
  const existing = host.querySelector<HTMLElement>(':scope > .abyss-project-timeline-today');
  const today = `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const offset =
    (projectCalendarDayOrdinal(today) as number) -
    (projectCalendarDayOrdinal(window.startDay) as number);
  if (offset < 0 || offset >= window.dayCount) {
    existing?.remove();
    return;
  }
  const marker = existing ?? host.createDiv({ cls: 'abyss-project-timeline-today' });
  const label = uiText('todayValue', { today });
  if (marker.getAttribute('aria-label') !== label) marker.setAttribute('aria-label', label);
  setPercent(marker, 'left', ((offset + 0.5) / window.dayCount) * 100);
}
