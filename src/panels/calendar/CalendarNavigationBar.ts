import { setIcon } from 'obsidian';
import { displayLocale, uiText } from '../../languages/messages';
import { openAnchoredPopover, type AnchoredPopover } from '../../ui/anchoredPopover';
import { isRealmHTMLElement } from '../../ui/domRealm';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { calendarTitle, type CalendarMoment } from './calendarDateNavigation';
import type { CalViewType } from './calendarViewType';

export interface CalendarNavigationBarCallbacks {
  readonly view: () => CalViewType;
  readonly date: () => CalendarMoment;
  readonly firstDayOfWeek: () => number;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onToday: () => void;
  /** Months are zero-based, as Moment numbers them. */
  readonly onSelectMonth: (month: number) => void;
  readonly onSelectYear: (year: number) => void;
  readonly onSelectView: (view: CalViewType, trigger: HTMLButtonElement) => void;
}

export interface CalendarNavigationBarOptions {
  /** The element that positions the pickers and bounds them. */
  readonly owner: HTMLElement;
  readonly interactionOwnership: InteractionOwnershipPort;
  readonly callbacks: CalendarNavigationBarCallbacks;
}

interface CalendarNavigationElements {
  readonly monthButton: HTMLButtonElement;
  readonly fullTitle: HTMLElement;
  readonly compactTitle: HTMLElement;
  readonly yearButton: HTMLButtonElement;
}

const VIEW_LABELS: Record<CalViewType, string> = {
  get today() {
    return uiText('day');
  },
  get week() {
    return uiText('week');
  },
  get month() {
    return uiText('month');
  },
};
const VIEW_ICONS: Record<CalViewType, string> = {
  today: 'calendar',
  week: 'calendar-range',
  month: 'calendar-days',
};
const monthNames = (): string[] => [
  uiText('jan'),
  uiText('feb'),
  uiText('mar'),
  uiText('apr'),
  uiText('may'),
  uiText('jun'),
  uiText('jul'),
  uiText('aug'),
  uiText('sep'),
  uiText('oct'),
  uiText('nov'),
  uiText('dec'),
];

/** The calendar toolbar: previous, title (month and year pickers), next, Today, view switcher. */
export class CalendarNavigationBar {
  private elements_abyssPrivate: CalendarNavigationElements | null = null;
  private picker_abyssPrivate: AnchoredPopover | null = null;

  constructor(private readonly options_abyssPrivate: CalendarNavigationBarOptions) {}

  mount(parent: HTMLElement): void {
    const { callbacks } = this.options_abyssPrivate;
    const nav = parent.createDiv({ cls: 'abyss-cal-nav' });
    nav.addEventListener('focusin', (event) => {
      const target = event.target;
      if (
        !isRealmHTMLElement(target) ||
        !nav.isConnected ||
        !target.isConnected ||
        !nav.contains(target) ||
        nav.clientWidth <= 0 ||
        nav.scrollWidth <= nav.clientWidth
      )
        return;
      const bounds = nav.getBoundingClientRect();
      const left = bounds.left + nav.clientLeft;
      const right = left + nav.clientWidth;
      const control = target.getBoundingClientRect();
      if (control.left < left) nav.scrollLeft += Math.floor(control.left - left);
      else if (control.right > right) nav.scrollLeft += Math.ceil(control.right - right);
    });
    const left = nav.createDiv({ cls: 'abyss-cal-nav-left' });
    const prevButton = left.createEl('button', {
      cls: 'abyss-cal-nav-btn',
      attr: { 'aria-label': uiText('previous') },
    });
    setIcon(prevButton, 'chevron-left');
    const title = left.createDiv({ cls: 'abyss-cal-nav-title-group' });
    const monthButton = title.createEl('button', {
      cls: 'abyss-cal-nav-month',
      attr: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    });
    const fullTitle = monthButton.createSpan({ cls: 'abyss-cal-title-full' });
    const compactTitle = monthButton.createSpan({ cls: 'abyss-cal-title-compact' });
    const yearButton = title.createEl('button', {
      cls: 'abyss-cal-nav-year',
      attr: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    });
    const nextButton = left.createEl('button', {
      cls: 'abyss-cal-nav-btn',
      attr: { 'aria-label': uiText('next') },
    });
    setIcon(nextButton, 'chevron-right');
    const actions = nav.createDiv({ cls: 'abyss-cal-nav-right' });
    const todayButton = actions.createEl('button', { cls: 'abyss-cal-nav-today' });
    this.labelControl_abyssPrivate(todayButton, uiText('today'), 'locate-fixed');
    this.renderViewSwitcher_abyssPrivate(actions);
    this.elements_abyssPrivate = { monthButton, fullTitle, compactTitle, yearButton };

    monthButton.addEventListener('click', () => {
      this.toggleMonthPicker_abyssPrivate(monthButton);
    });
    yearButton.addEventListener('click', () => {
      this.toggleYearPicker_abyssPrivate(yearButton);
    });
    prevButton.addEventListener('click', () => {
      callbacks.onStep(-1);
    });
    nextButton.addEventListener('click', () => {
      callbacks.onStep(1);
    });
    todayButton.addEventListener('click', () => {
      callbacks.onToday();
    });
  }

  updateTitle(): void {
    const elements = this.elements_abyssPrivate;
    if (elements === null) return;
    const { callbacks } = this.options_abyssPrivate;
    const view = callbacks.view();
    const date = callbacks.date();
    const title = calendarTitle(view, date, callbacks.firstDayOfWeek());
    elements.fullTitle.textContent = title.primary;
    const compactFormat = view === 'today' ? 'MMM D' : 'MMM';
    elements.compactTitle.textContent =
      view === 'week'
        ? title.primary.replace(/^Week /u, 'W')
        : date.clone().locale(displayLocale(date.locale())).format(compactFormat);
    elements.monthButton.setAttribute(
      'aria-label',
      uiText('selectMonthValue', { primary: title.primary }),
    );
    elements.yearButton.textContent = title.year;
    // The picker edits the anchor's calendar year even when its rendered week crosses New Year.
    elements.yearButton.setAttribute(
      'aria-label',
      uiText('selectCalendarYearValue', { year: title.year }),
    );
  }

  closePicker(restoreFocus = false): void {
    this.picker_abyssPrivate?.close(restoreFocus);
  }

  private readonly viewButtons_abyssPrivate = new Map<CalViewType, HTMLButtonElement>();

  focusView(view: CalViewType): boolean {
    const button = this.viewButtons_abyssPrivate.get(view);
    if (button?.isConnected !== true) return false;
    button.focus({ preventScroll: true });
    return true;
  }

  destroy(): void {
    this.viewButtons_abyssPrivate.clear();
    this.closePicker();
    this.elements_abyssPrivate = null;
  }

  private labelControl_abyssPrivate(
    button: HTMLButtonElement,
    label: string,
    iconName: string,
  ): void {
    button.setAttribute('aria-label', label);
    const icon = button.createSpan({
      cls: 'abyss-cal-control-icon',
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(icon, iconName);
    button.createSpan({ cls: 'abyss-cal-control-label', text: label });
  }

  private renderViewSwitcher_abyssPrivate(host: HTMLElement): void {
    const { callbacks } = this.options_abyssPrivate;
    const switcher = host.createDiv({ cls: 'abyss-cal-view-switcher' });
    for (const view of ['today', 'week', 'month'] as const) {
      const button = switcher.createEl('button', {
        cls: `abyss-cal-view-btn${callbacks.view() === view ? ' is-active' : ''}`,
        attr: { 'aria-pressed': String(callbacks.view() === view) },
      });
      this.labelControl_abyssPrivate(button, VIEW_LABELS[view], VIEW_ICONS[view]);
      this.viewButtons_abyssPrivate.set(view, button);
      button.addEventListener('click', () => {
        callbacks.onSelectView(view, button);
      });
    }
  }

  /**
   * The month and year pickers float from the center pane like every other anchored list, so the
   * toolbar's scroll strip never clips them. The shared surface owns placement, outside and Escape
   * dismissal and shortcut ownership; the picker only keeps its anchor's expanded state in step.
   */
  private openPicker_abyssPrivate(
    anchor: HTMLElement,
    cls: 'abyss-month-picker' | 'abyss-year-picker',
    label: string,
  ): AnchoredPopover {
    const { owner, interactionOwnership } = this.options_abyssPrivate;
    const popover = openAnchoredPopover({
      owner,
      anchor,
      boundary: owner,
      preferred: 'below-start',
      cls,
      attr: { role: 'dialog', 'aria-modal': 'false', 'aria-label': label },
      ownership: interactionOwnership,
      onClose: (restoreFocus) => {
        anchor.setAttribute('aria-expanded', 'false');
        if (this.picker_abyssPrivate === popover) this.picker_abyssPrivate = null;
        if (restoreFocus && anchor.isConnected) anchor.focus();
      },
    });
    this.picker_abyssPrivate = popover;
    anchor.setAttribute('aria-expanded', 'true');
    return popover;
  }

  private seatPicker_abyssPrivate(popover: AnchoredPopover): void {
    popover.reposition();
    const selectedOption = popover.element.querySelector<HTMLElement>('button.is-active');
    const firstOption = popover.element.querySelector<HTMLElement>('button:not(:disabled)');
    (selectedOption ?? firstOption)?.focus({ preventScroll: true });
  }

  private toggleMonthPicker_abyssPrivate(anchor: HTMLElement): void {
    if (this.picker_abyssPrivate?.element.hasClass('abyss-month-picker') === true) {
      this.closePicker();
      return;
    }
    this.closePicker();
    const popover = this.openPicker_abyssPrivate(
      anchor,
      'abyss-month-picker',
      uiText('selectMonth'),
    );
    const picker = popover.element;
    const { callbacks } = this.options_abyssPrivate;
    const currentMonth = callbacks.date().month();
    monthNames().forEach((name, month) => {
      const selected = month === currentMonth;
      const button = picker.createEl('button', {
        cls: 'abyss-month-picker-btn',
        text: name,
        attr: { 'aria-pressed': String(selected) },
      });
      if (selected) button.addClass('is-active');
      button.addEventListener('click', () => {
        callbacks.onSelectMonth(month);
      });
    });
    this.seatPicker_abyssPrivate(popover);
  }

  private toggleYearPicker_abyssPrivate(anchor: HTMLElement): void {
    if (this.picker_abyssPrivate?.element.hasClass('abyss-year-picker') === true) {
      this.closePicker();
      return;
    }
    this.closePicker();
    const popover = this.openPicker_abyssPrivate(anchor, 'abyss-year-picker', uiText('selectYear'));
    const picker = popover.element;
    const { callbacks } = this.options_abyssPrivate;
    const currentYear = callbacks.date().year();
    for (let year = currentYear - 5; year <= currentYear + 5; year++) {
      this.renderYearOption_abyssPrivate(picker, year, currentYear);
    }
    this.seatPicker_abyssPrivate(popover);
  }

  private renderYearOption_abyssPrivate(
    picker: HTMLElement,
    year: number,
    currentYear: number,
  ): void {
    const selected = year === currentYear;
    const button = picker.createEl('button', {
      cls: 'abyss-year-picker-btn',
      text: String(year),
      attr: { 'aria-pressed': String(selected) },
    });
    if (selected) button.addClass('is-active');
    button.addEventListener('click', () => {
      this.options_abyssPrivate.callbacks.onSelectYear(year);
    });
  }
}
