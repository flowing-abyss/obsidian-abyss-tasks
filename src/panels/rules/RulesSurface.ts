import { Notice, Platform, ToggleComponent, type App } from 'obsidian';
import { uiFragment, uiText } from '../../languages/messages';
import { emptyRule } from '../../rules/ruleDraft';
import type { RuleFolder, StoredRule } from '../../rules/ruleFile';
import type { RuleDefinition, RuleIssue, RuleStatusCatalog } from '../../rules/ruleSchema';
import type { RulesPanelServices } from '../../rules/RulesPanelServices';
import type { RuleRunIssue } from '../../rules/RulesRuntime';
import type { RulesStoreEvent } from '../../rules/RuleStore';
import { validateRule } from '../../rules/ruleValidation';
import { labelWithElement } from '../../ui/guardedDomWrites';
import { InteractionRegistry, type InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { renderAddTaskTrigger } from '../../ui/taskCapture/renderAddTaskTrigger';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import {
  nameRuleControl,
  RuleChoicePicker,
  writeRuleIcon,
  type Choice,
  type RuleGroupChoice,
} from './ruleChoicePicker';
import { renderRuleForm } from './RuleForm';
import { icon } from './ruleFormControls';
import { RuleGroupModal } from './RuleGroupModal';
import { RuleInspector } from './RuleInspector';
import { RuleIssueButton } from './RuleIssueButton';
import { RuleReorder } from './RuleReorder';
import { RuleVaultPreviewSection } from './RuleVaultPreviewSection';

export interface RulesSurfaceState {
  readonly selected: string | undefined;
  readonly editing: boolean;
  readonly filter: string;
  readonly format: 'list' | 'cards';
  readonly chatTab: boolean;
  readonly detachedRuleId: string | undefined;
}
interface Options {
  state?: RulesSurfaceState;
  ownership?: InteractionOwnershipPort | undefined;
  app: App;
  center: HTMLElement;
  right: HTMLElement;
  services: RulesPanelServices;
  header(header: HTMLElement, controls: HTMLElement): void;
  configure(): void;
}
function groupChoice({ id, name }: RuleFolder): Choice {
  return { value: id, label: name };
}
function button(
  host: HTMLElement,
  label: string,
  click: () => void,
  cls?: string,
): HTMLButtonElement {
  const b = host.createEl('button', { text: label, attr: { type: 'button' } });
  if (cls !== undefined) b.addClass(cls);
  b.onclick = click;
  return b;
}
function toggle(
  host: HTMLElement,
  initial: boolean,
  options: { label: string; header?: boolean },
  click: () => void,
): (next: boolean) => void {
  const frame = options.header === true ? host.createDiv({ cls: 'abyss-rule-enable' }) : undefined;
  const control = new ToggleComponent(frame ?? host);
  const element = frame ?? control.toggleEl;
  if (frame !== undefined) {
    control.toggleEl.setAttrs({ 'aria-hidden': 'true', tabindex: '-1' });
    frame.onclick = (event) => {
      if (event.target === frame) control.setValue(!control.getValue());
    };
  }
  element.setAttrs({ role: 'switch', 'aria-label': options.label, tabindex: '0' });
  let confirmed = initial,
    updating = false;
  const sync = (next: boolean): void => {
    confirmed = next;
    updating = true;
    try {
      control.setValue(next);
      element.setAttribute('aria-checked', String(next));
    } finally {
      updating = false;
    }
  };
  sync(initial);
  control.onChange(() => {
    if (updating) return;
    click();
    sync(confirmed);
  });
  element.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      control.setValue(!control.getValue());
    },
    true,
  );
  return sync;
}
function syncInput(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  if (field.value !== value) field.value = value;
}
function title(def: RuleDefinition): string {
  return def.name.trim() === '' ? uiText('untitledRule') : def.name;
}
type EntryFields = {
  icon: HTMLButtonElement;
  name: HTMLInputElement;
  description: HTMLTextAreaElement;
  group: RuleGroupChoice;
  vaultPreview: HTMLElement;
  enabled: (value: boolean) => void;
  form: HTMLElement;
  nameIssue: RuleIssueButton;
  descriptionIssue: RuleIssueButton;
  groupIssue: RuleIssueButton;
  validation: readonly RuleIssue[];
  recovery: HTMLElement;
};
interface ListedRule {
  article: HTMLElement;
  actions: HTMLElement;
  entry: StoredRule;
  invalid: boolean;
  warning?: HTMLButtonElement;
}
function ruleSections(
  groups: readonly RuleFolder[],
  rules: readonly StoredRule[],
  filter: string,
): Array<{ group: RuleFolder; entries: StoredRule[] }> {
  const ungrouped: RuleFolder = { id: '', name: uiText('ungrouped') };
  const folders = new Map(groups.map((group) => [group.id, group]));
  const sections: Array<{ group: RuleFolder; entries: StoredRule[] }> = [];
  for (const entry of rules) {
    const group = folders.get(entry.definition.groupId ?? '') ?? ungrouped;
    if (filter !== '' && filter !== group.id) continue;
    const previous = sections[sections.length - 1];
    if (previous?.group === group) previous.entries.push(entry);
    else sections.push({ group, entries: [entry] });
  }
  const selected = folders.get(filter);
  if (sections.length === 0 && selected !== undefined)
    sections.push({ group: selected, entries: [] });
  return sections;
}

export class RulesSurface {
  readonly popovers: InteractionRegistry<string>;
  private readonly root_abyssPrivate: HTMLElement;
  private readonly order: RuleReorder;
  private readonly headerPicker_abyssPrivate: RuleChoicePicker;
  private readonly vaultPreview: RuleVaultPreviewSection;
  private readonly rows = new Map<string, ListedRule>();
  private statuses: RuleStatusCatalog;
  private draftIssues: readonly RuleRunIssue[] = [];
  private headerIssue_abyssPrivate: RuleIssueButton | undefined;
  private operationError_abyssPrivate: string | undefined;
  private readonly inspector_abyssPrivate: RuleInspector;
  private readonly stop_abyssPrivate: () => void;
  private readonly stopRuntime_abyssPrivate: () => void;
  private readonly editor_abyssPrivate = Symbol(uiText('ruleEditor'));
  private selected_abyssPrivate: string | undefined;
  private editing_abyssPrivate = false;
  private filter_abyssPrivate = '';
  private format_abyssPrivate: 'list' | 'cards' = 'list';
  private ownEdit_abyssPrivate = false;
  private current_abyssPrivate: StoredRule | undefined;
  private fields_abyssPrivate: EntryFields | undefined;
  private formView: ReturnType<typeof renderRuleForm> | undefined;
  private closed_abyssPrivate = false;
  private pulseEnd_abyssPrivate: (() => void) | undefined;
  private modal_abyssPrivate: RuleGroupModal | undefined;
  private listing_abyssPrivate: HTMLElement | undefined;
  constructor(private readonly options_abyssPrivate: Options) {
    this.statuses = options_abyssPrivate.services.statuses();
    this.popovers = new InteractionRegistry(options_abyssPrivate.ownership);
    this.headerPicker_abyssPrivate = new RuleChoicePicker(this.popovers);
    this.vaultPreview = new RuleVaultPreviewSection(
      options_abyssPrivate.services.runtime,
      (task, signal) => options_abyssPrivate.services.openSource(task, signal),
      (issues) => {
        this.draftIssues = issues;
        this.refreshEditorIssues_abyssPrivate();
      },
    );
    this.root_abyssPrivate = options_abyssPrivate.center.createDiv({ cls: 'abyss-rule-surface' });
    this.order = new RuleReorder(this.root_abyssPrivate);
    this.inspector_abyssPrivate = new RuleInspector(
      options_abyssPrivate.right,
      options_abyssPrivate.services,
      {
        editor: this.editor_abyssPrivate,
        chatTab: options_abyssPrivate.state?.chatTab === true,
        configure: () => {
          options_abyssPrivate.configure();
        },
        applied: (id) => {
          this.applied(id);
        },
      },
      options_abyssPrivate.state?.detachedRuleId,
    );
    this.stop_abyssPrivate = this.store_abyssPrivate.subscribe((e) => {
      this.updated(e);
    });
    this.stopRuntime_abyssPrivate = options_abyssPrivate.services.runtime.subscribe((event) => {
      if (event === 'semantics') this.refreshStatuses();
      this.runtimeStatus_abyssPrivate();
    });
    this.restore(options_abyssPrivate.state);
    this.runtimeStatus_abyssPrivate();
  }
  refreshLanguage(): void {
    if (!this.editing_abyssPrivate) this.collection_abyssPrivate();
  }

  private runtimeStatus_abyssPrivate(): void {
    const { running, report } = this.options_abyssPrivate.services.runtime.status;
    const run = this.root_abyssPrivate.querySelector<HTMLButtonElement>('.abyss-rule-run-all');
    run?.setAttribute('aria-busy', String(running));
    if (this.editing_abyssPrivate) this.refreshEditorIssues_abyssPrivate();
    else this.refreshListIssues_abyssPrivate(report.issues);
    const failure = this.store_abyssPrivate.state.error;
    const messages = report.issues
      .filter((issue) => issue.ruleId === '')
      .map((issue) => issue.message);
    const operation = failure ?? this.operationError_abyssPrivate;
    if (operation !== undefined) messages.unshift(operation);
    this.headerIssue_abyssPrivate?.update(
      [...new Set(messages)],
      failure === undefined
        ? undefined
        : {
            label: uiText('retry'),
            run: () => {
              this.run_abyssPrivate(this.store_abyssPrivate.retry());
            },
          },
    );
  }
  private refreshListIssues_abyssPrivate(issues: readonly RuleRunIssue[]): void {
    const affected = new Set<string>();
    for (const { ruleId, revision } of issues) {
      const row = this.rows.get(ruleId);
      if (row !== undefined && (revision === undefined || row.entry.revision === revision))
        affected.add(ruleId);
    }
    for (const [id, row] of this.rows)
      this.updateRowIssue_abyssPrivate(id, row, row.invalid || affected.has(id));
  }
  private updateRowIssue_abyssPrivate(id: string, row: ListedRule, visible: boolean): void {
    if (!visible) {
      row.warning?.remove();
      delete row.warning;
      return;
    }
    if (row.warning !== undefined) return;
    row.warning = icon(
      row.actions,
      uiText('reviewIssuesForValue', { value: title(row.entry.definition) }),
      {
        icon: 'triangle-alert',
        cls: 'clickable-icon abyss-rule-issue-button',
        click: () => {
          this.open_abyssPrivate(id, false);
          this.revealIssue();
        },
      },
    );
    row.actions.insertBefore(row.warning, row.actions.querySelector('[role="switch"]'));
  }
  private refreshStatuses(): void {
    const next = this.options_abyssPrivate.services.statuses();
    if (JSON.stringify(this.statuses) === JSON.stringify(next)) return;
    this.statuses = next;
    for (const row of this.rows.values())
      row.invalid = validateRule(row.entry.definition, next).length > 0;
    const fields = this.fields_abyssPrivate,
      entry = this.current_abyssPrivate;
    if (fields === undefined || entry === undefined) return;
    fields.validation = validateRule(entry.definition, next);
    this.form(fields.form, fields.validation);
    this.inspector_abyssPrivate.refreshPreview(fields.validation.length === 0);
    this.updateVaultPreview(fields, entry);
  }
  get state(): RulesSurfaceState {
    return {
      selected: this.selected_abyssPrivate,
      editing: this.editing_abyssPrivate,
      format: this.format_abyssPrivate,
      filter: this.filter_abyssPrivate,
      chatTab: this.inspector_abyssPrivate.chatVisible,
      detachedRuleId: this.inspector_abyssPrivate.detachedRuleId,
    };
  }
  private restore(state: RulesSurfaceState | undefined): void {
    if (state !== undefined) {
      this.format_abyssPrivate = state.format;
      this.filter_abyssPrivate = state.filter;
      this.selected_abyssPrivate = state.selected;
      if (state.editing && state.selected !== undefined && this.find_abyssPrivate() !== undefined) {
        this.open_abyssPrivate(state.selected);
        return;
      }
    }
    this.collection_abyssPrivate();
  }
  private get store_abyssPrivate(): RulesPanelServices['store'] {
    return this.options_abyssPrivate.services.store;
  }
  private find_abyssPrivate(id = this.selected_abyssPrivate): StoredRule | undefined {
    return this.store_abyssPrivate.state.rules.find((r) => r.definition.id === id);
  }
  private report(cause: unknown): void {
    const message = cause instanceof Error ? cause.message : uiText('couldNotUpdateRule');
    if (this.closed_abyssPrivate) {
      new Notice(message);
      return;
    }
    if (this.store_abyssPrivate.state.error === undefined)
      this.operationError_abyssPrivate = message;
    this.runtimeStatus_abyssPrivate();
  }
  private run_abyssPrivate(p: Promise<unknown>): void {
    if (this.operationError_abyssPrivate !== undefined) {
      this.operationError_abyssPrivate = undefined;
      this.runtimeStatus_abyssPrivate();
    }
    p.catch((cause: unknown) => {
      this.report(cause);
    });
  }
  private storageUpdated(): void {
    this.runtimeStatus_abyssPrivate();
    if (
      !this.editing_abyssPrivate &&
      this.store_abyssPrivate.state.ready &&
      this.listing_abyssPrivate?.dataset['ready'] !== 'true'
    )
      this.collection_abyssPrivate();
  }
  private updated(e: RulesStoreEvent): void {
    if (this.closed_abyssPrivate) return;
    if (e === 'storage') {
      this.storageUpdated();
      return;
    }
    const entry = this.find_abyssPrivate();
    if (this.editing_abyssPrivate && entry !== undefined) {
      this.updateEditor_abyssPrivate(entry, e);
      return;
    }
    if (entry === undefined) {
      this.selected_abyssPrivate = undefined;
      this.editing_abyssPrivate = false;
    }
    if (this.listing_abyssPrivate !== undefined && e === 'counts') this.refreshCounts();
    else if (this.listing_abyssPrivate !== undefined && e === 'archive')
      this.refreshListArchives_abyssPrivate();
    else this.collection_abyssPrivate();
  }
  private refreshListArchives_abyssPrivate(): void {
    // Archive runs can finish while the native group filter is open.
    for (const entry of this.store_abyssPrivate.state.rules) {
      const row = this.rows.get(entry.definition.id);
      if (row === undefined || row.entry.pendingArchive === entry.pendingArchive) continue;
      row.entry = entry;
      row.article.querySelector('.abyss-rule-recovery')?.remove();
      this.archive_abyssPrivate(row.article, entry);
    }
  }
  private refreshCounts(): void {
    for (const node of this.root_abyssPrivate.querySelectorAll<HTMLElement>('[data-rule-count]')) {
      const entry = this.find_abyssPrivate(node.dataset['ruleCount']);
      if (entry !== undefined) node.setText(this.count_abyssPrivate(entry));
    }
  }
  private count_abyssPrivate(entry: StoredRule): string {
    return String(entry.runCount) + (entry.runCount === 1 ? uiFragment('run') : uiFragment('runs'));
  }
  private shell_abyssPrivate(label: string): {
    controls: HTMLElement;
    body: HTMLElement;
    header: HTMLElement;
  } {
    this.order.clear();
    this.rows.clear();
    this.clearEditorFeedback_abyssPrivate();
    this.headerIssue_abyssPrivate?.dispose();
    this.operationError_abyssPrivate = undefined;
    this.headerPicker_abyssPrivate.close();
    this.vaultPreview.clear();
    this.root_abyssPrivate.empty();
    const header = this.root_abyssPrivate.createDiv({ cls: 'abyss-center-header' });
    if (this.editing_abyssPrivate)
      icon(header, uiText('backToRules'), {
        icon: 'arrow-left',
        cls: 'abyss-view-state-btn',
        click: () => {
          this.back();
        },
      });
    header.createEl('h2', { cls: 'abyss-center-title', text: label });
    const controls = header.createDiv({ cls: 'abyss-center-controls' });
    this.headerIssue_abyssPrivate = new RuleIssueButton(
      controls,
      uiText('ruleNotices'),
      this.popovers,
    );
    this.options_abyssPrivate.header(header, controls);
    const body = this.root_abyssPrivate.createDiv({ cls: 'abyss-center-scroll abyss-rule-body' });
    return { controls, body, header };
  }
  private collection_abyssPrivate(): void {
    const scrollTop = this.listing_abyssPrivate?.scrollTop ?? 0;
    this.current_abyssPrivate = undefined;
    const { controls, body } = this.shell_abyssPrivate(uiText('rules'));
    this.listing_abyssPrivate = body;
    body.dataset['ready'] = String(this.store_abyssPrivate.state.ready);
    const state = this.store_abyssPrivate.state;
    const footer = this.root_abyssPrivate.createDiv({ cls: 'abyss-add-task-bar' });
    const add = renderAddTaskTrigger(
      footer,
      () => {
        this.create();
      },
      uiText('new'),
    );
    add.disabled = !state.ready;
    if (state.ready && !state.groups.some((group) => group.id === this.filter_abyssPrivate))
      this.filter_abyssPrivate = '';
    this.groupFilter_abyssPrivate(controls, body);
    const views = new ViewModeSwitcher(
      controls,
      uiText('viewLayout'),
      [
        { value: 'list', label: uiText('list'), icon: 'list' },
        { value: 'cards', label: uiText('cards'), icon: 'layout-grid' },
      ] as const,
      {
        groupTooltip: false,
        onSelect: (v) => {
          this.format_abyssPrivate = v;
          this.collection_abyssPrivate();
          this.focusLabel_abyssPrivate(v === 'cards' ? uiText('cards') : uiText('list'));
        },
      },
    );
    views.update(this.format_abyssPrivate);
    this.runAllButton(controls);
    this.renderRows_abyssPrivate(body, scrollTop);
    this.inspector_abyssPrivate.setRule(undefined, false);
    this.runtimeStatus_abyssPrivate();
  }
  private renderRows_abyssPrivate(body: HTMLElement, scrollTop: number): void {
    const state = this.store_abyssPrivate.state;
    for (const { group, entries } of ruleSections(
      state.groups,
      state.rules,
      this.filter_abyssPrivate,
    ))
      this.groupRows(body, group, entries);
    this.order.bind(
      [...body.querySelectorAll<HTMLElement>('.abyss-rule-row')],
      uiText('rule'),
      (id, anchor, side) => {
        this.run_abyssPrivate(this.store_abyssPrivate.moveRule(id, anchor, side));
      },
    );
    if (body.childElementCount === 0)
      body.createEl('p', {
        cls: 'abyss-center-empty',
        text: state.ready ? uiText('noRulesYet') : uiText('loadingRules'),
      });
    body.scrollTop = scrollTop;
  }
  private runAllButton(controls: HTMLElement): void {
    icon(controls, uiText('runAllRules'), {
      icon: 'play',
      cls: 'abyss-view-state-btn abyss-rule-run-all',
      click: () => {
        this.run_abyssPrivate(this.options_abyssPrivate.services.runtime.runAll());
      },
    });
  }
  private groupFilter_abyssPrivate(controls: HTMLElement, body: HTMLElement): void {
    if (this.store_abyssPrivate.state.groups.length === 0) return;
    this.headerPicker_abyssPrivate.group(controls, uiText('groupFilter')).configure({
      value: this.filter_abyssPrivate,
      options: [
        { value: '', label: uiText('allGroups') },
        ...this.store_abyssPrivate.state.groups.map(groupChoice),
      ],
      change: (value) => {
        this.filter_abyssPrivate = value;
        const scrollTop = body.scrollTop;
        this.order.clear();
        this.rows.clear();
        this.headerPicker_abyssPrivate.close();
        body.empty();
        this.renderRows_abyssPrivate(body, scrollTop);
        this.runtimeStatus_abyssPrivate();
        this.focusLabel_abyssPrivate(uiText('groupFilter'));
      },
    });
  }
  private groupRows(body: HTMLElement, group: RuleFolder, rules: readonly StoredRule[]): void {
    const section = body.createEl('section');
    const head = section.createDiv({ cls: 'abyss-rule-heading' });
    head.createEl('h3', {
      text: group.name,
      ...(group.description !== undefined &&
        group.description !== '' && { attr: { title: group.description } }),
    });
    head.createSpan({ cls: 'abyss-rule-hint', text: String(rules.length) });
    if (group.id !== '')
      icon(head, uiText('editValue', { label: group.name }), {
        icon: 'pencil',
        click: () => {
          this.groupModal_abyssPrivate(group);
        },
      });
    const rows = section.createDiv({
      cls: this.format_abyssPrivate === 'cards' ? 'abyss-rule-cards' : 'abyss-rule-list',
    });
    for (const entry of rules) this.ruleRow(rows, entry);
    if (rules.length === 0) rows.createEl('p', { text: uiText('noRulesInThisGroup') });
  }
  private ruleRow(host: HTMLElement, entry: StoredRule): void {
    const def = entry.definition,
      name = title(def);
    const row = host.createEl('article', {
      cls: 'abyss-rule-row',
      attr: { 'data-rule-id': def.id },
    });
    this.ruleIconButton_abyssPrivate(row, def);
    const open = button(
      row,
      name,
      () => {
        this.open_abyssPrivate(def.id);
      },
      'abyss-rule-open',
    );
    open.empty();
    const titleEl = open.createSpan({ cls: 'abyss-rule-title', text: name });
    labelWithElement(open, titleEl);
    const description = def.description?.trim() ?? '';
    if (description !== '') {
      const caption = open.createSpan({
        text: description,
        cls: 'abyss-rule-caption abyss-rule-hint',
        attr: { id: `${titleEl.id}-caption` },
      });
      open.setAttribute('aria-describedby', caption.id);
    }
    row.toggleClass('is-selected', this.selected_abyssPrivate === def.id);
    const actions = row.createDiv({ cls: 'abyss-rule-line' });
    this.rows.set(def.id, {
      article: row,
      actions,
      entry,
      invalid: validateRule(def, this.statuses).length > 0,
    });
    actions.createSpan({
      text: this.count_abyssPrivate(entry),
      cls: 'abyss-rule-hint',
      attr: { 'data-rule-count': def.id },
    });
    toggle(actions, entry.enabled, { label: uiText('enableValue', { value: name }) }, () => {
      this.enable_abyssPrivate(def.id);
    });
    icon(actions, uiText('deleteValue', { value: name }), {
      icon: 'x',
      click: () => {
        this.run_abyssPrivate(this.store_abyssPrivate.removeRule(def.id, entry.revision));
      },
    });
    row.onclick = (e) => {
      if (e.target === row) this.open_abyssPrivate(def.id);
    };
    this.archive_abyssPrivate(row, entry);
  }
  private ruleIconButton_abyssPrivate(host: HTMLElement, rule: RuleDefinition): HTMLButtonElement {
    const label = this.editing_abyssPrivate
      ? uiText('changeRuleIcon')
      : uiText('changeIconForValue', { value: title(rule) });
    const trigger = host.createEl('button', {
      cls: 'clickable-icon abyss-rule-icon',
      attr: { type: 'button', 'aria-label': label },
    });
    writeRuleIcon(trigger, rule);
    this.headerPicker_abyssPrivate.bind(trigger, (page) => {
      const opened = this.find_abyssPrivate(rule.id);
      if (opened === undefined) {
        page.close();
        return;
      }
      return page.chooseIcon(opened.definition.icon ?? '', (icon) => {
        const current = this.find_abyssPrivate(rule.id);
        if (current === undefined || icon === (current.definition.icon ?? '')) return;
        this.run_abyssPrivate(
          this.store_abyssPrivate.editRule(
            { ...current.definition, icon },
            current.revision,
            this.editor_abyssPrivate,
          ),
        );
        if (!this.editing_abyssPrivate)
          this.focusRowButton_abyssPrivate(rule.id, '.abyss-rule-icon');
      });
    });
    return trigger;
  }
  private archive_abyssPrivate(host: HTMLElement, entry: StoredRule): void {
    const pending = entry.pendingArchive;
    if (pending === undefined) return;
    const box = host.createDiv({ cls: 'abyss-rule-recovery' });
    box.createEl('p', {
      text: uiText('archivePausedInspectValueLineValueAnd', {
        source: pending.source,
        value2: String(pending.line + 1),
        destination: pending.destination,
      }),
    });
    button(box, uiText('resumeArchive'), () => {
      this.run_abyssPrivate(
        this.options_abyssPrivate.services.runtime.resumeArchive(
          entry.definition.id,
          pending.token,
          entry.revision,
        ),
      );
    });
  }
  private focusLabel_abyssPrivate(label: string): void {
    [...this.root_abyssPrivate.querySelectorAll<HTMLElement>('[aria-label],[data-rule-control]')]
      .find((el) => (el.getAttribute('aria-label') ?? el.dataset['ruleControl']) === label)
      ?.focus({ preventScroll: true });
  }
  private create(): void {
    const rule = emptyRule(this.options_abyssPrivate.services.id());
    this.run_abyssPrivate(
      this.store_abyssPrivate.addRule(
        this.filter_abyssPrivate !== '' ? { ...rule, groupId: this.filter_abyssPrivate } : rule,
      ),
    );
    if (this.find_abyssPrivate(rule.id) !== undefined) {
      this.open_abyssPrivate(rule.id, true);
      this.fields_abyssPrivate?.name.select();
    }
  }
  private open_abyssPrivate(id: string, focusName = !Platform.isPhone): void {
    const entry = this.find_abyssPrivate(id);
    if (entry === undefined) return;
    if (this.editing_abyssPrivate && this.selected_abyssPrivate !== id) this.finish_abyssPrivate();
    this.selected_abyssPrivate = id;
    this.editing_abyssPrivate = true;
    this.listing_abyssPrivate = undefined;
    const { controls, body } = this.shell_abyssPrivate(uiText('editRule'));
    body.dataset['ruleId'] = id;
    const group = this.headerPicker_abyssPrivate.group(controls, uiText('ruleGroup'));
    const enabled = toggle(
      controls,
      entry.enabled,
      { label: uiText('enableRule'), header: true },
      () => {
        this.enable_abyssPrivate(id);
      },
    );
    const nameRow = body.createDiv({ cls: 'abyss-rule-clause' });
    const ruleIcon = this.ruleIconButton_abyssPrivate(nameRow, entry.definition);
    const name = nameRow.createEl('input', {
      cls: 'abyss-rule-name',
      attr: { placeholder: uiText('untitledRule') },
    });
    const descriptionRow = body.createDiv({ cls: 'abyss-rule-clause' });
    const description = descriptionRow.createEl('textarea', {
      cls: 'abyss-rule-description',
      attr: { placeholder: uiText('addADescriptionLabel'), rows: '1' },
    });
    nameRuleControl(name, uiText('ruleName'), body);
    nameRuleControl(description, uiText('ruleDescription'), body);
    name.oninput = () => {
      this.meta_abyssPrivate({ name: name.value });
    };
    description.oninput = () => {
      this.meta_abyssPrivate({ description: description.value });
    };
    const recovery = body.createDiv(),
      form = body.createDiv(),
      vaultPreview = body.createDiv();
    const ownership = this.popovers;
    this.fields_abyssPrivate = {
      icon: ruleIcon,
      name,
      description,
      group,
      enabled,
      nameIssue: new RuleIssueButton(nameRow, uiText('ruleIssue'), ownership, [name]),
      descriptionIssue: new RuleIssueButton(descriptionRow, uiText('descriptionIssue'), ownership, [
        description,
      ]),
      groupIssue: new RuleIssueButton(controls, uiText('ruleGroupIssue'), ownership, [
        group.element,
      ]),
      validation: [],
      form,
      recovery,
      vaultPreview,
    };
    this.current_abyssPrivate = undefined;
    this.updateEditor_abyssPrivate(entry, 'groups');
    this.runtimeStatus_abyssPrivate();
    if (focusName) name.focus({ preventScroll: true });
    else this.focusLabel_abyssPrivate(uiText('backToRules'));
  }
  private meta_abyssPrivate(
    patch: Partial<Pick<RuleDefinition, 'name' | 'description' | 'groupId'>>,
  ): void {
    const entry = this.current_abyssPrivate;
    if (entry !== undefined) this.change_abyssPrivate({ ...entry.definition, ...patch }, false);
  }
  private picks(group: RuleGroupChoice, def: RuleDefinition): void {
    const folders = this.store_abyssPrivate.state.groups;
    const selected = folders.find((g) => g.id === def.groupId);
    const options: Choice[] = [
      { value: '', label: uiText('ungrouped') },
      ...folders.map(groupChoice),
      { value: '$new', label: uiText('newGroupLabel') },
    ];
    if (selected !== undefined) options.push({ value: '$edit', label: uiText('editGroupLabel') });
    group.configure({
      value: selected?.id ?? '',
      unavailable: def.groupId !== undefined && selected === undefined,
      options,
      change: (v) => {
        if (v === '$new' || v === '$edit') {
          this.picks(group, def);
          this.groupModal_abyssPrivate(v === '$edit' ? selected : undefined);
        } else this.assignGroup_abyssPrivate(v);
      },
    });
  }
  private assignGroup_abyssPrivate(id: string): void {
    const current = this.current_abyssPrivate;
    if (current === undefined) return;
    const next = { ...current.definition };
    if (id !== '') next.groupId = id;
    else delete next.groupId;
    this.change_abyssPrivate(next, false);
  }
  private groupModal_abyssPrivate(group?: RuleFolder): void {
    const target = this.editing_abyssPrivate ? this.current_abyssPrivate : undefined;
    const isNew = group === undefined;
    let opened = group;
    this.modal_abyssPrivate?.close();
    this.modal_abyssPrivate = new RuleGroupModal(
      this.options_abyssPrivate.app,
      group ?? { id: this.options_abyssPrivate.services.id(), name: '' },
      !isNew,
      async (g) => {
        const store = this.store_abyssPrivate;
        const creating = opened === undefined && target !== undefined;
        const saving = store.putGroup(
          g,
          creating ? { ruleId: target.definition.id, revision: target.revision } : undefined,
          opened,
        );
        // The store publishes an accepted assignment before its disk write settles.
        if (creating) opened = store.state.groups.find((item) => item.id === g.id);
        await saving;
      },
    );
    this.modal_abyssPrivate.open();
  }
  private updateEditor_abyssPrivate(entry: StoredRule, event: RulesStoreEvent): void {
    const fields = this.fields_abyssPrivate;
    if (fields === undefined) return;
    const old = this.current_abyssPrivate;
    this.current_abyssPrivate = entry;
    writeRuleIcon(fields.icon, entry.definition);
    syncInput(fields.name, entry.definition.name);
    syncInput(fields.description, entry.definition.description ?? '');
    fields.enabled(entry.enabled);
    if (event === 'groups' || old?.definition.groupId !== entry.definition.groupId)
      this.picks(fields.group, entry.definition);
    this.refreshArchive(fields.recovery, entry, old, event);
    const previous = old?.definition;
    if (previous !== entry.definition) this.updateDefinition(entry.definition, fields, previous);
    if (event !== 'counts') this.refreshEditorIssues_abyssPrivate();
    this.updateVaultPreview(fields, entry, old);
  }
  private updateVaultPreview(fields: EntryFields, entry: StoredRule, old?: StoredRule): void {
    if (old?.definition === entry.definition && old.enabled === entry.enabled) return;
    fields.vaultPreview.hidden = entry.enabled || fields.validation.length > 0;
    if (fields.vaultPreview.hidden) this.vaultPreview.clear();
    else this.vaultPreview.render(fields.vaultPreview, entry.definition);
  }
  private refreshArchive(
    host: HTMLElement,
    entry: StoredRule,
    old: StoredRule | undefined,
    event: RulesStoreEvent,
  ): void {
    if (event === 'archive' || old?.revision !== entry.revision) {
      host.empty();
      this.archive_abyssPrivate(host, entry);
    }
  }
  private updateDefinition(
    def: RuleDefinition,
    fields: EntryFields,
    previous: RuleDefinition | undefined,
  ): void {
    const issues = validateRule(def, this.statuses);
    fields.validation = issues;
    if (
      !this.ownEdit_abyssPrivate &&
      JSON.stringify([previous?.when, previous?.then]) !== JSON.stringify([def.when, def.then])
    )
      this.form(fields.form, issues);
    this.inspector_abyssPrivate.setRule(def, true, fields.validation.length === 0);
  }
  private refreshEditorIssues_abyssPrivate(): void {
    const fields = this.fields_abyssPrivate,
      entry = this.current_abyssPrivate;
    if (fields === undefined || entry === undefined) return;
    const report = this.options_abyssPrivate.services.runtime.status.report.issues;
    const notices = [...report, ...this.draftIssues].filter(
      (issue) =>
        issue.ruleId === entry.definition.id &&
        (issue.revision === undefined || issue.revision === entry.revision),
    );
    const messages = (path: string): string[] =>
      fields.validation.filter((issue) => issue.path === path).map((issue) => issue.message);
    const name = [...messages('id'), ...messages('rule'), ...messages('name')];
    const general = notices
      .filter((issue) => issue.nodeId === undefined)
      .map((issue) => issue.message);
    fields.nameIssue.update([...new Set([...name, ...general])], undefined, name.length > 0);
    fields.descriptionIssue.update(messages('description'));
    fields.groupIssue.update(messages('groupId'));
    this.formView?.refresh(fields.validation, notices);
  }
  private form(host: HTMLElement, issues: readonly RuleIssue[]): void {
    const original = this.current_abyssPrivate?.definition;
    if (original === undefined) return;
    const active = host.ownerDocument.activeElement;
    const label = active?.getAttribute('data-rule-control') ?? active?.getAttribute('aria-label');
    const node = active?.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode'];
    this.formView?.dispose();
    const svc = this.options_abyssPrivate.services;
    this.formView = renderRuleForm(
      host,
      {
        initialIssues: issues,
        ownership: this.popovers,
        read: () => {
          return this.current_abyssPrivate?.definition.id === original.id
            ? this.current_abyssPrivate.definition
            : original;
        },
        statuses: () => this.statuses,
        id: () => svc.id(),
        change: (rule, structure) => {
          if (!this.closed_abyssPrivate && this.editing_abyssPrivate)
            this.change_abyssPrivate(rule, structure);
        },
      },
      this.order,
    );
    this.restoreFormFocus(host, label, node);
  }
  private restoreFormFocus(
    host: HTMLElement,
    label: string | null | undefined,
    node: string | undefined,
  ): void {
    if (label != null && node !== undefined) {
      const region = [...host.querySelectorAll<HTMLElement>('[data-rule-node]')].find(
        (el) => el.dataset['ruleNode'] === node,
      );
      const target = [
        ...(region?.querySelectorAll<HTMLElement>('[aria-label],[data-rule-control]') ?? []),
      ].find(
        (el) =>
          (el.getAttribute('aria-label') ?? el.dataset['ruleControl']) === label &&
          el.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode'] === node,
      );
      target?.focus({ preventScroll: true });
    }
  }
  private change_abyssPrivate(def: RuleDefinition, structural: boolean): void {
    const current = this.current_abyssPrivate;
    if (current?.definition.id !== def.id) return;
    this.ownEdit_abyssPrivate = !structural;
    try {
      this.run_abyssPrivate(
        this.store_abyssPrivate.editRule(def, current.revision, this.editor_abyssPrivate),
      );
    } finally {
      this.ownEdit_abyssPrivate = false;
    }
  }
  private enable_abyssPrivate(id: string): void {
    const entry = this.find_abyssPrivate(id);
    if (entry === undefined) return;
    if (!entry.enabled && validateRule(entry.definition, this.statuses).length > 0) {
      if (!this.editing_abyssPrivate) this.open_abyssPrivate(id);
      this.revealIssue();
      return;
    }
    this.run_abyssPrivate(this.store_abyssPrivate.setEnabled(id, entry.revision, !entry.enabled));
  }
  private revealIssue(): void {
    const issue = this.root_abyssPrivate.querySelector<HTMLButtonElement>(
      '.abyss-rule-body .abyss-rule-issue-button:not([hidden])',
    );
    if (issue === null) this.fields_abyssPrivate?.groupIssue.reveal();
    else {
      issue.focus();
      issue.click();
    }
  }
  private finish_abyssPrivate(): void {
    if (this.selected_abyssPrivate !== undefined)
      this.run_abyssPrivate(
        this.store_abyssPrivate.finishEditing(this.selected_abyssPrivate, this.editor_abyssPrivate),
      );
  }
  private back(): void {
    this.editing_abyssPrivate = false;
    this.finish_abyssPrivate();
    this.collection_abyssPrivate();
    if (this.selected_abyssPrivate !== undefined)
      this.focusRowButton_abyssPrivate(this.selected_abyssPrivate, '.abyss-rule-open');
  }
  private focusRowButton_abyssPrivate(id: string, selector: string): void {
    [...this.root_abyssPrivate.querySelectorAll<HTMLElement>('.abyss-rule-row')]
      .find((row) => row.dataset['ruleId'] === id)
      ?.querySelector<HTMLButtonElement>(selector)
      ?.focus({ preventScroll: true });
  }
  private applied(id: string): void {
    this.filter_abyssPrivate = '';
    this.open_abyssPrivate(id);
    const row = [...this.root_abyssPrivate.querySelectorAll<HTMLElement>('[data-rule-id]')].find(
      (e) => e.dataset['ruleId'] === id,
    );
    if (row !== undefined) {
      row.addClass('is-just-created');
      this.pulseEnd_abyssPrivate?.();
      const owner = row.ownerDocument.defaultView;
      const timer = owner?.setTimeout(() => {
        row.removeClass('is-just-created');
        this.pulseEnd_abyssPrivate = undefined;
      }, 1400);
      this.pulseEnd_abyssPrivate = () => {
        owner?.clearTimeout(timer);
        row.removeClass('is-just-created');
      };
    }
    row?.scrollIntoView({ block: 'nearest' });
  }
  private clearEditorFeedback_abyssPrivate(): void {
    this.formView?.dispose();
    this.formView = undefined;
    this.fields_abyssPrivate?.nameIssue.dispose();
    this.fields_abyssPrivate?.descriptionIssue.dispose();
    this.fields_abyssPrivate?.groupIssue.dispose();
    this.fields_abyssPrivate = undefined;
  }
  dispose(): void {
    this.closed_abyssPrivate = true;
    this.order.dispose();
    this.headerPicker_abyssPrivate.close();
    this.vaultPreview.clear();
    this.clearEditorFeedback_abyssPrivate();
    this.headerIssue_abyssPrivate?.dispose();
    this.pulseEnd_abyssPrivate?.();
    this.stop_abyssPrivate();
    this.stopRuntime_abyssPrivate();
    this.modal_abyssPrivate?.close();
    if (this.editing_abyssPrivate) this.finish_abyssPrivate();
    this.inspector_abyssPrivate.dispose();
    this.popovers.destroy();
    this.root_abyssPrivate.remove();
  }
}
