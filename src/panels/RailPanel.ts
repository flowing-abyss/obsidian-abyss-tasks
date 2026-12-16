import { setIcon } from 'obsidian';
import type { AppState, ViewMode } from '../app/AppState';
import { uiText } from '../languages/messages';
import type { PanelNavigationActions } from '../views/panelNavigation';

interface RailItem {
  mode: ViewMode;
  icon: string;
  label: string;
}

const ITEMS: RailItem[] = [
  {
    mode: 'tasks',
    icon: 'list-checks',
    get label() {
      return uiText('tasks');
    },
  },
  {
    mode: 'calendar',
    icon: 'calendar-days',
    get label() {
      return uiText('calendar');
    },
  },
  {
    mode: 'projects',
    icon: 'folder-kanban',
    get label() {
      return uiText('projects');
    },
  },
  {
    mode: 'rules',
    icon: 'workflow',
    get label() {
      return uiText('rules');
    },
  },
  {
    mode: 'statistics',
    icon: 'chart-no-axes-combined',
    get label() {
      return uiText('analysis');
    },
  },
  {
    mode: 'search',
    icon: 'search',
    get label() {
      return uiText('search');
    },
  },
];

export class RailPanel {
  private el!: HTMLElement;
  private trackingHostEl: HTMLElement | undefined;
  private offMode?: () => void;
  private settingsLifecycle: {
    button: HTMLElement;
    modal: HTMLElement;
    observer: MutationObserver;
  } | null = null;

  constructor(
    private readonly state: AppState,
    private readonly app: {
      setting?: {
        open?: () => void;
        openTabById?: (id: string) => void;
        modalEl?: HTMLElement;
      };
    },
    private readonly navigation?: PanelNavigationActions,
    private readonly modes: { statistics?: boolean; rules?: boolean } = {},
  ) {}

  mount(container: HTMLElement): void {
    this.el = container;
    // The rail is rebuilt on every mode change, so the tracking widget's own element is created
    // once here and re-placed by each render instead of being remounted with the buttons.
    this.trackingHostEl = container.createDiv({ cls: 'abyss-rail-tracking', attr: { hidden: '' } });
    this.offMode = this.state.on('mode', () => {
      this.render();
    });
    this.render();
  }

  /** The element the rail keeps alive for whoever owns the time tracking widget. */
  trackingHost(): HTMLElement | undefined {
    return this.trackingHostEl;
  }

  destroy(): void {
    this.disposeSettingsLifecycle();
    this.offMode?.();
    this.trackingHostEl = undefined;
    this.el.empty();
  }

  refreshLanguage(): void {
    this.render();
  }

  private render(): void {
    this.disposeSettingsLifecycle();
    this.el.empty();
    const mode = this.state.get('mode');

    const topGroup = this.el.createDiv({ cls: 'abyss-rail-top' });
    for (const item of ITEMS) {
      if (item.mode === 'rules' && this.modes.rules !== true) continue;
      if (item.mode === 'statistics' && this.modes.statistics !== true) continue;
      const btn = topGroup.createEl('button', {
        cls: `abyss-rail-btn${mode === item.mode ? ' is-active' : ''}`,
        attr: { 'aria-label': item.label },
      });
      setIcon(btn, item.icon);
      btn.addEventListener('click', () => {
        this.openMode(item.mode);
      });
    }

    // Settings at bottom, under whatever time tracking has to say
    const bottomGroup = this.el.createDiv({ cls: 'abyss-rail-bottom' });
    if (this.trackingHostEl !== undefined) bottomGroup.appendChild(this.trackingHostEl);
    const settingsBtn = bottomGroup.createEl('button', {
      cls: 'abyss-rail-btn',
      attr: { 'aria-label': uiText('settings') },
    });
    setIcon(settingsBtn, 'settings');
    settingsBtn.addEventListener('click', () => {
      this.openSettings(settingsBtn);
    });
  }

  private openSettings(settingsButton: HTMLButtonElement): void {
    this.disposeSettingsLifecycle();
    const modal = this.openSettingsTab();
    const OwnerMutationObserver = modal?.ownerDocument.defaultView?.MutationObserver;
    if (modal === undefined || !modal.isConnected || OwnerMutationObserver == null) return;
    settingsButton.addClass('is-active');
    const observer = new OwnerMutationObserver(() => {
      if (this.isClosedSettingsLifecycle(this.settingsLifecycle, modal, observer)) {
        this.disposeSettingsLifecycle();
      }
    });
    this.settingsLifecycle = { button: settingsButton, modal, observer };
    observer.observe(modal.ownerDocument.body, { childList: true, subtree: true });
  }

  openSettingsTab(): HTMLElement | undefined {
    this.app.setting?.open?.();
    this.app.setting?.openTabById?.('abyss-tasks');
    return this.app.setting?.modalEl;
  }

  private isClosedSettingsLifecycle(
    lifecycle: RailPanel['settingsLifecycle'],
    modal: HTMLElement,
    observer: MutationObserver,
  ): boolean {
    return (
      lifecycle !== null &&
      lifecycle.modal === modal &&
      lifecycle.observer === observer &&
      !modal.isConnected
    );
  }

  private openMode(mode: ViewMode): void {
    const action = {
      tasks: 'openTasks',
      calendar: 'openCalendar',
      rules: 'openRules',
      statistics: 'openStatistics',
      projects: 'openProjects',
      search: 'openSearch',
    } as const;
    this.navigation?.[action[mode]]();
  }

  private disposeSettingsLifecycle(): void {
    const lifecycle = this.settingsLifecycle;
    this.settingsLifecycle = null;
    lifecycle?.observer.disconnect();
    lifecycle?.button.removeClass('is-active');
  }
}
