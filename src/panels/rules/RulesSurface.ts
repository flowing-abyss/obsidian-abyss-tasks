import { Notice, Platform, ToggleComponent, type App } from 'obsidian';
import { emptyRule } from '../../rules/ruleDraft';
import type { RuleFolder, StoredRule } from '../../rules/ruleFile';
import type { RuleDefinition, RuleIssue } from '../../rules/ruleSchema';
import type { RulesPanelServices } from '../../rules/RulesPanelServices';
import type { RulesStoreEvent } from '../../rules/RuleStore';
import { validateRule } from '../../rules/ruleValidation';
import { labelWithElement, writeIcon } from '../../ui/guardedDomWrites';
import { InteractionRegistry, type InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { renderAddTaskTrigger } from '../../ui/taskCapture/renderAddTaskTrigger';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import { choiceButton, nameRuleControl, RuleChoicePicker, type Choice } from './ruleChoicePicker';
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
function groupChoice({ id, name, icon }: RuleFolder): Choice {
  return { value: id, label: name, ...(icon !== undefined && { icon }) };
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
  return def.name.trim() === '' ? 'Untitled rule' : def.name;
}
type EntryFields = {
  name: HTMLInputElement;
  description: HTMLTextAreaElement;
  group: HTMLButtonElement;
  vaultPreview: HTMLElement;
  enabled: (value: boolean) => void;
  form: HTMLElement;
  nameIssue: RuleIssueButton;
  descriptionIssue: RuleIssueButton;
  groupIssue: RuleIssueButton;
  valid: boolean;
  recovery: HTMLElement;
};
function ruleSections(
  groups: readonly RuleFolder[],
  rules: readonly StoredRule[],
  filter: string,
): Array<{ group: RuleFolder; entries: StoredRule[] }> {
  const ungrouped: RuleFolder = { id: '', name: 'Ungrouped' };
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
  private readonly headerPicker: RuleChoicePicker;
  private readonly vaultPreview: RuleVaultPreviewSection;
  private headerIssue: RuleIssueButton | undefined;
  private operationError: string | undefined;
  private readonly inspector_abyssPrivate: RuleInspector;
  private readonly stop_abyssPrivate: () => void;
  private readonly stopRuntime_abyssPrivate: () => void;
  private readonly editor_abyssPrivate = Symbol('Rule editor');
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
    this.popovers = new InteractionRegistry(options_abyssPrivate.ownership);
    this.headerPicker = new RuleChoicePicker(this.popovers);
    this.vaultPreview = new RuleVaultPreviewSection(
      options_abyssPrivate.services.runtime,
      (task, signal) => options_abyssPrivate.services.openSource(task, signal),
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
    this.stopRuntime_abyssPrivate = options_abyssPrivate.services.runtime.subscribe(() => {
      this.runtimeStatus_abyssPrivate();
    });
    this.restore(options_abyssPrivate.state);
    this.runtimeStatus_abyssPrivate();
  }
  private runtimeStatus_abyssPrivate(): void {
    const { running, report } = this.options_abyssPrivate.services.runtime.status;
    const run = this.root_abyssPrivate.querySelector<HTMLButtonElement>(
      '[aria-label="Run all rules"]',
    );
    run?.setAttribute('aria-busy', String(running));
    const issues = report.issues.filter(
      (issue) =>
        !this.editing_abyssPrivate ||
        issue.ruleId === '' ||
        issue.ruleId === this.selected_abyssPrivate,
    );
    const failure = this.store_abyssPrivate.state.error;
    const messages = issues.map((issue) => issue.message);
    const operation = failure ?? this.operationError;
    if (operation !== undefined) messages.unshift(operation);
    this.headerIssue?.update(
      [...new Set(messages)],
      failure === undefined
        ? undefined
        : {
            label: 'Retry',
            run: () => {
              this.run_abyssPrivate(this.store_abyssPrivate.retry());
            },
          },
    );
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
    const message = cause instanceof Error ? cause.message : 'Could not update rule.';
    if (this.closed_abyssPrivate) {
      new Notice(message);
      return;
    }
    if (this.store_abyssPrivate.state.error === undefined) this.operationError = message;
    this.runtimeStatus_abyssPrivate();
  }
  private run_abyssPrivate(p: Promise<unknown>): void {
    if (this.operationError !== undefined) {
      this.operationError = undefined;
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
    else this.collection_abyssPrivate();
  }
  private refreshCounts(): void {
    for (const node of this.root_abyssPrivate.querySelectorAll<HTMLElement>('[data-rule-count]')) {
      const entry = this.find_abyssPrivate(node.dataset['ruleCount']);
      if (entry !== undefined) node.setText(this.count_abyssPrivate(entry));
    }
  }
  private count_abyssPrivate(entry: StoredRule): string {
    return String(entry.runCount) + (entry.runCount === 1 ? ' run' : ' runs');
  }
  private shell_abyssPrivate(label: string): {
    controls: HTMLElement;
    body: HTMLElement;
    header: HTMLElement;
  } {
    this.order.clear();
    this.clearEditorFeedback();
    this.headerIssue?.dispose();
    this.operationError = undefined;
    this.headerPicker.close();
    this.vaultPreview.clear();
    this.root_abyssPrivate.empty();
    const header = this.root_abyssPrivate.createDiv({ cls: 'abyss-center-header' });
    if (this.editing_abyssPrivate)
      icon(header, 'Back to rules', {
        icon: 'arrow-left',
        click: () => {
          this.back();
        },
      });
    header.createEl('h2', { cls: 'abyss-center-title', text: label });
    const controls = header.createDiv({ cls: 'abyss-center-controls' });
    this.headerIssue = new RuleIssueButton(controls, 'Rule notices', this.popovers);
    this.options_abyssPrivate.header(header, controls);
    const body = this.root_abyssPrivate.createDiv({ cls: 'abyss-center-scroll abyss-rule-body' });
    return { controls, body, header };
  }
  private collection_abyssPrivate(): void {
    const scrollTop = this.listing_abyssPrivate?.scrollTop ?? 0;
    this.current_abyssPrivate = undefined;
    const { controls, body } = this.shell_abyssPrivate('Rules');
    this.fields_abyssPrivate = undefined;
    this.listing_abyssPrivate = body;
    body.dataset['ready'] = String(this.store_abyssPrivate.state.ready);
    const state = this.store_abyssPrivate.state;
    const footer = this.root_abyssPrivate.createDiv({ cls: 'abyss-add-task-bar' });
    const add = renderAddTaskTrigger(
      footer,
      () => {
        this.create();
      },
      'New',
    );
    add.disabled = !state.ready;
    if (state.ready && !state.groups.some((group) => group.id === this.filter_abyssPrivate))
      this.filter_abyssPrivate = '';
    this.groupFilter(controls);
    const views = new ViewModeSwitcher(
      controls,
      'View layout',
      [
        { value: 'list', label: 'List', icon: 'list' },
        { value: 'cards', label: 'Cards', icon: 'layout-grid' },
      ] as const,
      {
        groupTooltip: false,
        onSelect: (v) => {
          this.format_abyssPrivate = v;
          this.collection_abyssPrivate();
          this.focusLabel_abyssPrivate(v === 'cards' ? 'Cards' : 'List');
        },
      },
    );
    views.update(this.format_abyssPrivate);
    this.runAllButton(controls);
    for (const { group, entries } of ruleSections(
      state.groups,
      state.rules,
      this.filter_abyssPrivate,
    ))
      this.groupRows(body, group, entries);
    this.order.bind(
      [...body.querySelectorAll<HTMLElement>('.abyss-rule-row')],
      'Rule',
      (id, anchor, side) => {
        this.run_abyssPrivate(this.store_abyssPrivate.moveRule(id, anchor, side));
      },
    );
    if (body.childElementCount === 0)
      body.createEl('p', {
        cls: 'abyss-center-empty',
        text: state.ready ? 'No rules yet.' : 'Loading rules…',
      });
    body.scrollTop = scrollTop;
    this.inspector_abyssPrivate.setRule(this.find_abyssPrivate()?.definition, false);
    this.runtimeStatus_abyssPrivate();
  }
  private runAllButton(controls: HTMLElement): void {
    icon(controls, 'Run all rules', {
      icon: 'play',
      click: () => {
        this.run_abyssPrivate(
          this.options_abyssPrivate.services.runtime.runAll().then((r) => {
            const count = `${r.changed} confirmed ${r.changed === 1 ? 'run' : 'runs'}.`;
            new Notice(
              r.issues.length === 0
                ? count
                : `${count} ${r.issues.map((issue) => issue.message).join(' ')}`,
            );
          }),
        );
      },
    });
  }
  private groupFilter(controls: HTMLElement): void {
    if (this.store_abyssPrivate.state.groups.length === 0) return;
    this.headerPicker.select(controls, 'Group filter', {
      value: this.filter_abyssPrivate,
      options: [
        { value: '', label: 'All groups' },
        ...this.store_abyssPrivate.state.groups.map(groupChoice),
      ],
      change: (value) => {
        this.filter_abyssPrivate = value;
        this.collection_abyssPrivate();
        this.focusLabel_abyssPrivate('Group filter');
      },
    });
  }
  private groupRows(body: HTMLElement, group: RuleFolder, rules: readonly StoredRule[]): void {
    const section = body.createEl('section');
    const head = section.createDiv({ cls: 'abyss-rule-heading' });
    if (group.icon !== undefined)
      writeIcon(head.createSpan({ attr: { 'aria-hidden': 'true' } }), group.icon);
    head.createEl('h3', {
      text: group.name,
      ...(group.description !== undefined &&
        group.description !== '' && { attr: { title: group.description } }),
    });
    head.createSpan({ cls: 'abyss-rule-hint', text: String(rules.length) });
    if (group.id !== '')
      icon(head, `Edit ${group.name}`, {
        icon: 'pencil',
        click: () => {
          this.groupModal_abyssPrivate(group);
        },
      });
    const rows = section.createDiv({
      cls: this.format_abyssPrivate === 'cards' ? 'abyss-rule-cards' : 'abyss-rule-list',
    });
    for (const entry of rules) this.ruleRow(rows, entry, group.icon);
    if (rules.length === 0) rows.createEl('p', { text: 'No rules in this group.' });
  }
  private ruleRow(host: HTMLElement, entry: StoredRule, groupIcon?: string): void {
    const def = entry.definition,
      name = title(def);
    const row = host.createEl('article', {
      cls: 'abyss-rule-row',
      attr: { 'data-rule-id': def.id },
    });
    const open = button(
      row,
      name,
      () => {
        this.open_abyssPrivate(def.id);
      },
      'abyss-rule-open',
    );
    open.empty();
    writeIcon(
      open.createSpan({ cls: 'abyss-rule-hint', attr: { 'aria-hidden': 'true' } }),
      groupIcon ?? 'workflow',
    );
    const titleEl = open.createSpan({ cls: 'abyss-rule-title', text: name });
    labelWithElement(open, titleEl);
    const description = def.description?.trim() ?? '';
    if (description !== '')
      open.createSpan({ text: description, cls: 'abyss-rule-caption abyss-rule-hint' });
    row.toggleClass('is-selected', this.selected_abyssPrivate === def.id);
    const actions = row.createDiv({ cls: 'abyss-rule-line' });
    actions.createSpan({
      text: this.count_abyssPrivate(entry),
      cls: 'abyss-rule-hint',
      attr: { 'data-rule-count': def.id },
    });
    toggle(actions, entry.enabled, { label: `Enable ${name}` }, () => {
      this.enable_abyssPrivate(def.id);
    });
    icon(actions, `Delete ${name}`, {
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
  private archive_abyssPrivate(host: HTMLElement, entry: StoredRule): void {
    const pending = entry.pendingArchive;
    if (pending === undefined) return;
    const box = host.createDiv({ cls: 'abyss-rule-recovery' });
    box.createEl('p', {
      text: `Archive paused. Inspect ${pending.source} (line ${String(pending.line + 1)}) and ${
        pending.destination
      } before resuming.`,
    });
    button(box, 'Resume archive', () => {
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
    const { controls, body } = this.shell_abyssPrivate('Edit rule');
    body.dataset['ruleId'] = id;
    const group = choiceButton(controls, 'Rule group');
    const enabled = toggle(controls, entry.enabled, { label: 'Enable rule', header: true }, () => {
      this.enable_abyssPrivate(id);
    });
    const nameRow = body.createDiv({ cls: 'abyss-rule-clause' });
    const name = nameRow.createEl('input', {
      cls: 'abyss-rule-name',
      attr: { placeholder: 'Untitled rule' },
    });
    const descriptionRow = body.createDiv({ cls: 'abyss-rule-clause' });
    const description = descriptionRow.createEl('textarea', {
      cls: 'abyss-rule-description',
      attr: { placeholder: 'Add a description', rows: '1' },
    });
    nameRuleControl(name, 'Rule name', body);
    nameRuleControl(description, 'Rule description', body);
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
      name,
      description,
      group,
      enabled,
      nameIssue: new RuleIssueButton(nameRow, 'Rule name issue', ownership, [name]),
      descriptionIssue: new RuleIssueButton(descriptionRow, 'Description issue', ownership, [
        description,
      ]),
      groupIssue: new RuleIssueButton(controls, 'Rule group issue', ownership, [group]),
      valid: false,
      form,
      recovery,
      vaultPreview,
    };
    this.current_abyssPrivate = undefined;
    this.updateEditor_abyssPrivate(entry, 'groups');
    this.runtimeStatus_abyssPrivate();
    if (focusName) name.focus({ preventScroll: true });
    else this.focusLabel_abyssPrivate('Back to rules');
  }
  private meta_abyssPrivate(
    patch: Partial<Pick<RuleDefinition, 'name' | 'description' | 'groupId'>>,
  ): void {
    const entry = this.current_abyssPrivate;
    if (entry !== undefined) this.change_abyssPrivate({ ...entry.definition, ...patch }, false);
  }
  private picks(group: HTMLButtonElement, def: RuleDefinition): void {
    const folders = this.store_abyssPrivate.state.groups;
    const selected = folders.find((g) => g.id === def.groupId);
    const options: Choice[] = [
      { value: '', label: 'Ungrouped' },
      ...folders.map(groupChoice),
      { value: '$new', label: 'New group…' },
    ];
    if (selected !== undefined) options.push({ value: '$edit', label: 'Edit group…' });
    this.headerPicker.configure(group, 'Rule group', {
      value: selected?.id ?? '',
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
    syncInput(fields.name, entry.definition.name);
    syncInput(fields.description, entry.definition.description ?? '');
    fields.enabled(entry.enabled);
    if (event === 'groups' || old?.definition.groupId !== entry.definition.groupId)
      this.picks(fields.group, entry.definition);
    this.refreshArchive(fields.recovery, entry, old, event);
    const previous = old?.definition;
    if (previous !== entry.definition) this.updateDefinition(entry.definition, fields, previous);
    else if (event === 'groups')
      this.inspector_abyssPrivate.setRule(entry.definition, true, fields.valid);
    this.updateVaultPreview(fields, entry, old);
  }
  private updateVaultPreview(
    fields: EntryFields,
    entry: StoredRule,
    old: StoredRule | undefined,
  ): void {
    if (old?.definition === entry.definition && old.enabled === entry.enabled) return;
    fields.vaultPreview.hidden = entry.enabled || !fields.valid;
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
    const issues = validateRule(def, this.options_abyssPrivate.services.statuses());
    fields.valid = issues.length === 0;
    const messages = (path: string): string[] =>
      issues.filter((issue) => issue.path === path).map((issue) => issue.message);
    fields.nameIssue.update([...messages('name'), ...messages('id'), ...messages('rule')]);
    fields.descriptionIssue.update(messages('description'));
    fields.groupIssue.update(messages('groupId'));
    if (
      !this.ownEdit_abyssPrivate &&
      JSON.stringify([previous?.when, previous?.then]) !== JSON.stringify([def.when, def.then])
    )
      this.form(fields.form, issues);
    else this.formView?.refresh(issues);
    this.inspector_abyssPrivate.setRule(def, true, fields.valid);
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
        statuses: () => svc.statuses(),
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
    if (
      !entry.enabled &&
      validateRule(entry.definition, this.options_abyssPrivate.services.statuses()).length > 0
    ) {
      if (!this.editing_abyssPrivate) this.open_abyssPrivate(id);
      const issue = this.root_abyssPrivate.querySelector<HTMLButtonElement>(
        '.abyss-rule-body .abyss-rule-issue-button:not([hidden])',
      );
      if (issue === null) this.fields_abyssPrivate?.group.focus();
      else {
        issue.focus();
        issue.click();
      }
      return;
    }
    this.run_abyssPrivate(this.store_abyssPrivate.setEnabled(id, entry.revision, !entry.enabled));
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
    const entry = this.find_abyssPrivate();
    if (entry !== undefined)
      [...this.root_abyssPrivate.querySelectorAll<HTMLElement>('.abyss-rule-row')]
        .find((row) => row.dataset['ruleId'] === entry.definition.id)
        ?.querySelector<HTMLButtonElement>('.abyss-rule-open')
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
  private clearEditorFeedback(): void {
    this.formView?.dispose();
    this.formView = undefined;
    this.fields_abyssPrivate?.nameIssue.dispose();
    this.fields_abyssPrivate?.descriptionIssue.dispose();
    this.fields_abyssPrivate?.groupIssue.dispose();
  }
  dispose(): void {
    this.closed_abyssPrivate = true;
    this.order.dispose();
    this.headerPicker.close();
    this.vaultPreview.clear();
    this.clearEditorFeedback();
    this.headerIssue?.dispose();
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
