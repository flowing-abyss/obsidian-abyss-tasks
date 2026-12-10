import { Notice, ToggleComponent, setIcon, type App } from 'obsidian';
import { emptyRule } from '../../rules/ruleDraft';
import type { RuleFolder, StoredRule } from '../../rules/ruleFile';
import type { RuleDefinition } from '../../rules/ruleSchema';
import type { RulesPanelServices } from '../../rules/RulesPanelServices';
import type { RulesStoreEvent } from '../../rules/RuleStore';
import { rulePredicates, validateRule } from '../../rules/ruleValidation';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import { renderRuleForm } from './RuleForm';
import { icon, ruleLabel } from './ruleFormControls';
import { RuleGroupModal } from './RuleGroupModal';
import { RuleInspector } from './RuleInspector';

export interface RulesSurfaceState {
  readonly selected: string | undefined;
  readonly editing: boolean;
  readonly filter: string;
  readonly format: 'list' | 'cards';
  readonly chatTab: boolean;
}
interface Options {
  state?: RulesSurfaceState;
  app: App;
  center: HTMLElement;
  right: HTMLElement;
  services: RulesPanelServices;
  header(header: HTMLElement, controls: HTMLElement): void;
  configure(): void;
}
function button(
  host: HTMLElement,
  label: string,
  click: () => void,
  cls?: string,
): HTMLButtonElement {
  const b = host.createEl('button', { text: label, attr: { type: 'button', 'aria-label': label } });
  if (cls !== undefined) b.addClass(cls);
  b.onclick = click;
  return b;
}
function toggle(
  host: HTMLElement,
  initial: boolean,
  label: string,
  click: () => void,
): (next: boolean) => void {
  const control = new ToggleComponent(host),
    element = control.toggleEl;
  element.setAttrs({ role: 'switch', 'aria-label': label, tabindex: '0' });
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
  group: HTMLSelectElement;
  enabled: (value: boolean) => void;
  form: HTMLElement;
  issue: HTMLElement;
  recovery: HTMLElement;
};
function rulesByGroup(
  groups: readonly RuleFolder[],
  rules: readonly StoredRule[],
): Map<string, StoredRule[]> {
  const ungrouped: StoredRule[] = [];
  const rows = new Map<string, StoredRule[]>([['', ungrouped]]);
  for (const group of groups) rows.set(group.id, []);
  for (const rule of rules) (rows.get(rule.definition.groupId ?? '') ?? ungrouped).push(rule);
  return rows;
}

export class RulesSurface {
  private readonly root: HTMLElement;
  private readonly error: HTMLElement;
  private readonly inspector: RuleInspector;
  private readonly stop: () => void;
  private readonly stopRuntime: () => void;
  private readonly diagnostic: HTMLElement;
  private readonly editor = Symbol('Rule editor');
  private selected: string | undefined;
  private editing = false;
  private filter = '';
  private format: 'list' | 'cards' = 'list';
  private ownEdit = false;
  private current: StoredRule | undefined;
  private fields: EntryFields | undefined;
  private closed = false;
  private pulseEnd: (() => void) | undefined;
  private modal: RuleGroupModal | undefined;
  private listing: HTMLElement | undefined;
  constructor(private readonly options: Options) {
    this.root = options.center.createDiv({ cls: 'abyss-rule-surface' });
    this.diagnostic = this.root.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
    this.error = this.root.createDiv({ attr: { role: 'alert' } });
    this.inspector = new RuleInspector(options.right, options.services, {
      editor: this.editor,
      chatTab: options.state?.chatTab === true,
      configure: () => {
        options.configure();
      },
      applied: (id) => {
        this.applied(id);
      },
    });
    this.stop = this.store.subscribe((e) => {
      this.updated(e);
    });
    this.stopRuntime = options.services.runtime.subscribe(() => {
      this.runtimeStatus();
    });
    this.restore(options.state);
    this.runtimeStatus();
    this.storage();
  }
  private runtimeStatus(): void {
    const { running, report } = this.options.services.runtime.status;
    const run = this.root.querySelector<HTMLButtonElement>('[aria-label="Run all rules"]');
    run?.setAttribute('aria-busy', String(running));
    const issues = report.issues.filter(
      (issue) => !this.editing || issue.ruleId === '' || issue.ruleId === this.selected,
    );
    this.diagnostic.setText(issues.map((issue) => issue.message).join(' '));
  }
  get state(): RulesSurfaceState {
    return {
      selected: this.selected,
      editing: this.editing,
      format: this.format,
      filter: this.filter,
      chatTab: this.inspector.chatVisible,
    };
  }
  private restore(state: RulesSurfaceState | undefined): void {
    if (state !== undefined) {
      this.format = state.format;
      this.filter = state.filter;
      this.selected = state.selected;
      if (state.editing && state.selected !== undefined && this.find() !== undefined) {
        this.open(state.selected);
        return;
      }
    }
    this.collection();
  }
  private get store(): RulesPanelServices['store'] {
    return this.options.services.store;
  }
  private find(id = this.selected): StoredRule | undefined {
    return this.store.state.rules.find((r) => r.definition.id === id);
  }
  private report(cause: unknown): void {
    const message = cause instanceof Error ? cause.message : 'Could not update rule.';
    if (this.closed) {
      new Notice(message);
      return;
    }
    if (this.store.state.error !== undefined) this.storage();
    else this.error.setText(message);
  }
  private run(p: Promise<unknown>): void {
    p.catch((cause: unknown) => {
      this.report(cause);
    });
  }
  private storage(): void {
    if (this.store.state.error === undefined) {
      if (this.error.querySelector('button') !== null) this.error.empty();
      return;
    }
    this.error.setText(`${this.store.state.error} `);
    button(this.error, 'Retry', () => {
      this.run(
        this.store.retry().then(() => {
          this.error.empty();
        }),
      );
    });
  }
  private storageUpdated(): void {
    this.storage();
    if (!this.editing && this.store.state.ready && this.listing?.dataset['ready'] !== 'true')
      this.collection();
  }
  private updated(e: RulesStoreEvent): void {
    if (this.closed) return;
    if (e === 'storage') {
      this.storageUpdated();
      return;
    }
    const entry = this.find();
    if (this.editing && entry !== undefined) {
      this.updateEditor(entry, e);
      return;
    }
    if (entry === undefined) {
      this.selected = undefined;
      this.editing = false;
    }
    if (this.listing !== undefined && e === 'counts') this.refreshCounts();
    else this.collection();
  }
  private refreshCounts(): void {
    for (const node of this.root.querySelectorAll<HTMLElement>('[data-rule-count]')) {
      const entry = this.find(node.dataset['ruleCount']);
      if (entry !== undefined) node.setText(this.count(entry));
    }
  }
  private count(entry: StoredRule): string {
    return String(entry.runCount) + (entry.runCount === 1 ? ' fix' : ' fixes');
  }
  private shell(label: string): { controls: HTMLElement; body: HTMLElement; header: HTMLElement } {
    this.root.replaceChildren(this.error, this.diagnostic);
    const header = this.root.createDiv({ cls: 'abyss-center-header abyss-rule-line' });
    if (this.editing)
      icon(header, 'Back to rules', {
        icon: 'arrow-left',
        click: () => {
          this.back();
        },
      });
    header.createEl('h2', { cls: 'abyss-center-title', text: label });
    const controls = header.createDiv({ cls: 'abyss-center-controls abyss-rule-line' });
    this.options.header(header, controls);
    const body = this.root.createDiv({ cls: 'abyss-center-scroll abyss-rule-body' });
    return { controls, body, header };
  }
  private collection(): void {
    this.fields = undefined;
    this.current = undefined;
    const { controls, body } = this.shell('Rules');
    this.listing = body;
    body.dataset['ready'] = String(this.store.state.ready);
    button(controls, 'New', () => {
      this.create();
    }).disabled = !this.store.state.ready;
    const state = this.store.state;
    const rows = rulesByGroup(state.groups, state.rules);
    if (state.ready && !rows.has(this.filter)) this.filter = '';
    this.groupFilter(controls);
    const views = new ViewModeSwitcher(
      controls,
      'View layout',
      [
        { value: 'list', label: 'List', icon: 'list' },
        { value: 'cards', label: 'Cards', icon: 'layout-grid' },
      ] as const,
      {
        onSelect: (v) => {
          this.format = v;
          this.collection();
          this.focusLabel(v === 'cards' ? 'Cards' : 'List');
        },
      },
    );
    views.update(this.format);
    icon(controls, 'Run all rules', {
      icon: 'play',
      click: () => {
        this.run(
          this.options.services.runtime.runAll().then((r) => {
            new Notice(`${r.changed} confirmed fixes`);
          }),
        );
      },
    });
    const groups = [{ id: '', name: 'Ungrouped' }, ...state.groups];
    for (const group of groups) {
      if (this.filter !== '' && this.filter !== group.id) continue;
      this.groupRows(body, group, rows.get(group.id) ?? []);
    }
    if (body.childElementCount === 0)
      body.createEl('p', {
        cls: 'abyss-center-empty',
        text: state.ready ? 'No rules yet.' : 'Loading rules…',
      });
    this.inspector.setRule(this.find()?.definition, false);
    this.runtimeStatus();
  }
  private groupFilter(controls: HTMLElement): void {
    if (this.store.state.groups.length === 0) return;
    const s = controls.createEl('select', {
      cls: 'dropdown',
      attr: { 'aria-label': 'Group filter' },
    });
    s.createEl('option', { value: '', text: 'All groups' });
    for (const g of this.store.state.groups) s.createEl('option', { value: g.id, text: g.name });
    s.value = this.filter;
    s.onchange = () => {
      this.filter = s.value;
      this.collection();
      this.focusLabel('Group filter');
    };
  }
  private groupRows(body: HTMLElement, group: RuleFolder, rules: readonly StoredRule[]): void {
    if (rules.length === 0 && this.filter === '') return;
    const section = body.createEl('section');
    const head = section.createDiv({ cls: 'abyss-rule-heading' });
    head.createEl('h3', { text: group.name, attr: { title: group.description ?? '' } });
    if (group.id !== '')
      icon(head, `Edit ${group.name}`, {
        icon: 'pencil',
        click: () => {
          this.groupModal(group);
        },
      });
    const rows = section.createDiv({
      cls: this.format === 'cards' ? 'abyss-rule-cards' : 'abyss-rule-list',
    });
    for (const entry of rules) this.ruleRow(rows, entry);
    if (rules.length === 0) rows.createEl('p', { text: 'No rules in this group.' });
  }
  private ruleRow(host: HTMLElement, entry: StoredRule): void {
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
        this.open(def.id);
      },
      'abyss-rule-open',
    );
    const glyph = open.createSpan();
    setIcon(glyph, 'workflow');
    open.prepend(glyph);
    const first = rulePredicates(def.when)[0];
    const hint =
      def.description ??
      (first === undefined ? 'Draft' : `${ruleLabel(first.field)} · ${ruleLabel(first.op)}`);
    row.createSpan({ text: hint, cls: 'abyss-rule-hint' });
    const actions = row.createDiv({ cls: 'abyss-rule-line' });
    actions.createSpan({
      text: this.count(entry),
      attr: { 'data-rule-count': def.id, title: 'Confirmed fixes' },
    });
    toggle(actions, entry.enabled, `Enable ${name}`, () => {
      this.enable(def.id);
    });
    icon(actions, `Delete ${name}`, {
      icon: 'x',
      click: () => {
        this.run(this.store.removeRule(def.id, entry.revision));
      },
    });
    row.onclick = (e) => {
      if (e.target === row || e.target === row.querySelector('.abyss-rule-hint')) this.open(def.id);
    };
    this.archive(row, entry);
  }
  private archive(host: HTMLElement, entry: StoredRule): void {
    const pending = entry.pendingArchive;
    if (pending === undefined) return;
    const box = host.createDiv({ cls: 'abyss-rule-recovery' });
    box.createEl('p', {
      text: `Archive paused. Inspect ${pending.source} (line ${String(pending.line + 1)}) and ${
        pending.destination
      } before resuming.`,
    });
    button(box, 'Resume archive', () => {
      this.run(
        this.options.services.runtime.resumeArchive(
          entry.definition.id,
          pending.token,
          entry.revision,
        ),
      );
    });
  }
  private focusLabel(label: string): void {
    [...this.root.querySelectorAll<HTMLElement>('[aria-label]')]
      .find((el) => el.getAttribute('aria-label') === label)
      ?.focus({ preventScroll: true });
  }
  private create(): void {
    const rule = emptyRule(this.options.services.id());
    this.run(this.store.addRule(this.filter !== '' ? { ...rule, groupId: this.filter } : rule));
    if (this.find(rule.id) !== undefined) {
      this.open(rule.id);
      this.fields?.name.select();
    }
  }
  private open(id: string): void {
    const entry = this.find(id);
    if (entry === undefined) return;
    if (this.editing && this.selected !== id) this.finish();
    this.selected = id;
    this.editing = true;
    this.listing = undefined;
    const { controls, body } = this.shell('Edit rule');
    body.dataset['ruleId'] = id;
    const group = controls.createEl('select', {
      cls: 'dropdown',
      attr: { 'aria-label': 'Rule group' },
    });
    const enabled = toggle(controls, entry.enabled, 'Enable rule', () => {
      this.enable(id);
    });
    const name = body.createEl('input', {
      cls: 'abyss-rule-name',
      attr: { 'aria-label': 'Rule name', placeholder: 'Untitled rule' },
    });
    const description = body.createEl('textarea', {
      cls: 'abyss-rule-description',
      attr: { 'aria-label': 'Rule description', placeholder: 'Add a description', rows: '2' },
    });
    name.oninput = () => {
      this.meta({ name: name.value });
    };
    description.oninput = () => {
      this.meta({ description: description.value });
    };
    const issue = body.createDiv({ attr: { role: 'status' } });
    const recovery = body.createDiv(),
      form = body.createDiv();
    this.fields = { name, description, group, enabled, issue, form, recovery };
    this.current = undefined;
    this.updateEditor(entry, 'groups');
    this.runtimeStatus();
    name.focus({ preventScroll: true });
  }
  private meta(patch: Partial<Pick<RuleDefinition, 'name' | 'description' | 'groupId'>>): void {
    const entry = this.current;
    if (entry !== undefined) this.change({ ...entry.definition, ...patch }, false);
  }
  private picks(group: HTMLSelectElement, def: RuleDefinition): void {
    group.empty();
    group.createEl('option', { text: 'Ungrouped', value: '' });
    for (const g of this.store.state.groups)
      group.createEl('option', { text: g.name, value: g.id });
    group.createEl('option', { text: 'New group…', value: '$new' });
    const selected = this.store.state.groups.find((g) => g.id === def.groupId);
    if (selected !== undefined) group.createEl('option', { text: 'Edit group…', value: '$edit' });
    group.value = selected?.id ?? '';
    group.onchange = () => {
      const v = group.value;
      if (v === '$new' || v === '$edit') {
        group.value = selected?.id ?? '';
        this.groupModal(v === '$edit' ? selected : undefined);
        return;
      }
      this.assignGroup(v);
    };
  }
  private assignGroup(id: string): void {
    const current = this.current;
    if (current === undefined) return;
    const next = { ...current.definition };
    if (id !== '') next.groupId = id;
    else delete next.groupId;
    this.change(next, false);
  }
  private groupModal(group?: RuleFolder): void {
    const target = this.editing ? this.selected : undefined;
    const isNew = group === undefined;
    this.modal?.close();
    this.modal = new RuleGroupModal(
      this.options.app,
      group ?? { id: this.options.services.id(), name: '' },
      !isNew,
      async (g) => {
        await this.store.putGroup(g);
        if (isNew && this.editing && this.selected === target) this.assignGroup(g.id);
      },
    );
    this.modal.open();
  }
  private updateEditor(entry: StoredRule, event: RulesStoreEvent): void {
    const fields = this.fields;
    if (fields === undefined) return;
    const old = this.current;
    this.current = entry;
    syncInput(fields.name, entry.definition.name);
    syncInput(fields.description, entry.definition.description ?? '');
    fields.enabled(entry.enabled);
    if (event === 'groups' || old?.definition.groupId !== entry.definition.groupId)
      this.picks(fields.group, entry.definition);
    this.refreshArchive(
      fields.recovery,
      entry,
      event === 'archive' || old?.revision !== entry.revision,
    );
    const previous = old?.definition;
    if (previous !== entry.definition) this.updateDefinition(entry.definition, fields, previous);
  }
  private refreshArchive(host: HTMLElement, entry: StoredRule, changed: boolean): void {
    if (changed) {
      host.empty();
      this.archive(host, entry);
    }
  }
  private updateDefinition(
    def: RuleDefinition,
    fields: EntryFields,
    previous: RuleDefinition | undefined,
  ): void {
    const issue = validateRule(def, this.options.services.statuses())[0];
    fields.issue.setText(issue === undefined ? '' : `${issue.path} · ${issue.message}`);
    if (
      !this.ownEdit &&
      JSON.stringify([previous?.when, previous?.then]) !== JSON.stringify([def.when, def.then])
    )
      this.form(fields.form);
    this.inspector.setRule(def, true);
  }
  private form(host: HTMLElement): void {
    const original = this.current?.definition;
    if (original === undefined) return;
    const active = host.ownerDocument.activeElement;
    const label = active?.getAttribute('aria-label');
    const node = active?.closest<HTMLElement>('[data-rule-node]')?.dataset['ruleNode'];
    host.empty();
    const svc = this.options.services;
    renderRuleForm(host, {
      read: () => {
        return this.current?.definition.id === original.id ? this.current.definition : original;
      },
      statuses: () => svc.statuses(),
      id: () => svc.id(),
      change: (rule, structure) => {
        if (!this.closed && this.editing) this.change(rule, structure);
      },
    });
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
      const target = [...(region?.querySelectorAll<HTMLElement>('[aria-label]') ?? [])].find(
        (el) => el.getAttribute('aria-label') === label,
      );
      target?.focus({ preventScroll: true });
    }
  }
  private change(def: RuleDefinition, structural: boolean): void {
    const current = this.current;
    if (current?.definition.id !== def.id) return;
    this.ownEdit = !structural;
    try {
      this.run(this.store.editRule(def, current.revision, this.editor));
    } finally {
      this.ownEdit = false;
    }
  }
  private enable(id: string): void {
    const entry = this.find(id);
    if (entry !== undefined) this.run(this.store.setEnabled(id, entry.revision, !entry.enabled));
  }
  private finish(): void {
    if (this.selected !== undefined) this.run(this.store.finishEditing(this.selected, this.editor));
  }
  private back(): void {
    this.editing = false;
    this.finish();
    this.collection();
    const entry = this.find();
    if (entry !== undefined) this.focusLabel(title(entry.definition));
  }
  private applied(id: string): void {
    this.filter = '';
    this.open(id);
    const row = [...this.root.querySelectorAll<HTMLElement>('[data-rule-id]')].find(
      (e) => e.dataset['ruleId'] === id,
    );
    if (row !== undefined) {
      row.addClass('is-just-created');
      this.pulseEnd?.();
      const owner = row.ownerDocument.defaultView;
      const timer = owner?.setTimeout(() => {
        row.removeClass('is-just-created');
        this.pulseEnd = undefined;
      }, 1400);
      this.pulseEnd = () => {
        owner?.clearTimeout(timer);
        row.removeClass('is-just-created');
      };
    }
    row?.scrollIntoView({ block: 'nearest' });
  }
  dispose(): void {
    this.closed = true;
    this.pulseEnd?.();
    this.stop();
    this.stopRuntime();
    this.modal?.close();
    if (this.editing) this.finish();
    this.inspector.dispose();
    this.root.remove();
  }
}
