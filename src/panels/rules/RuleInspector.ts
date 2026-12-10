import { Menu } from 'obsidian';
import type { RuleChatApi, RulesPanelServices } from '../../rules/RulesPanelServices';
import type { PreviewEdits } from '../../rules/rulePreview';
import type { RuleDefinition } from '../../rules/ruleSchema';
import { validateRule } from '../../rules/ruleValidation';
import type { RulePreview } from '../../rules/ruleWork';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';
import { renderRuleComparison } from './ruleComparison';

export class RuleInspector {
  private rule: RuleDefinition | undefined;
  private editing = false;
  private readonly chat: RuleChatApi;
  private readonly off: () => void;
  private readonly root: HTMLElement;
  private readonly previewHost: HTMLElement;
  private readonly comparison: HTMLElement;
  private readonly sample: HTMLDetailsElement;
  private readonly chatHost: HTMLElement;
  private readonly messages: HTMLElement;
  private readonly context: HTMLElement;
  private readonly prompt: HTMLTextAreaElement;
  private readonly provider: HTMLButtonElement;
  private readonly send: HTMLButtonElement;
  private readonly tabs: HTMLButtonElement[];
  private pending: AbortController | undefined;
  private edits: PreviewEdits = {};
  private last: RulePreview | undefined;
  constructor(
    host: HTMLElement,
    private readonly services: RulesPanelServices,
    actions: { configure(): void; applied(id: string): void; editor: symbol; chatTab: boolean },
  ) {
    this.chat = services.createChat((id) => {
      actions.applied(id);
    }, actions.editor);
    this.root = host.createDiv({ cls: 'abyss-rule-inspector' });
    const header = this.root.createDiv({
      cls: 'abyss-center-header',
      attr: { role: 'group', 'aria-label': 'Rule details' },
    });
    this.tabs = ['Task preview', 'Chat'].map((name, i) => {
      const btn = header.createEl('button', {
        text: name,
        cls: 'clickable-icon',
        attr: { 'aria-label': name, type: 'button' },
      });
      btn.onclick = () => {
        this.tab(i);
      };
      return btn;
    });
    this.previewHost = this.root.createDiv({ cls: 'abyss-rule-preview abyss-center-scroll' });
    this.comparison = this.previewHost.createDiv({ attr: { 'aria-live': 'polite' } });
    this.sample = this.previewHost.createEl('details');
    this.sample.createEl('summary', { text: 'Edit sample', attr: { 'aria-label': 'Edit sample' } });
    this.sample.ontoggle = () => {
      if (this.sample.open) this.sampleFields();
    };
    this.chatHost = this.root.createDiv({ cls: 'abyss-rule-chat' });
    this.messages = this.chatHost.createDiv({
      cls: 'abyss-center-scroll',
      attr: { role: 'log', 'aria-label': 'Conversation' },
    });
    const composer = this.chatHost.createDiv({ cls: 'abyss-rule-composer' });
    this.context = composer.createDiv();
    this.prompt = composer.createEl('textarea', {
      attr: {
        'aria-label': 'Message',
        placeholder: 'Message the rule assistant…',
        maxlength: '4000',
      },
    });
    const buttons = composer.createDiv({ cls: 'abyss-rule-line' });
    this.provider = buttons.createEl('button', {
      text: 'Connect provider',
      attr: { 'aria-label': 'Connect provider' },
    });
    this.provider.onclick = () => {
      actions.configure();
    };
    this.send = buttons.createEl('button', {
      text: 'Send',
      cls: 'mod-cta',
      attr: { 'aria-label': 'Send', 'aria-haspopup': 'menu' },
    });
    this.bindComposer();
    this.off = this.chat.subscribe(() => {
      this.updateChat();
    });
    this.tab(actions.chatTab ? 1 : 0);
    this.preview();
    this.updateChat();
  }
  private bindComposer(): void {
    this.send.onclick = () => {
      this.submit();
    };
    this.prompt.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    };
    this.send.oncontextmenu = (e) => {
      e.preventDefault();
      this.menu(e);
    };
    this.send.onkeydown = (e) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        this.menu();
      }
    };
  }
  get chatVisible(): boolean {
    return this.chatHost.hidden === false;
  }
  private menu(event?: MouseEvent): void {
    const menu = new Menu().addItem((i) =>
      i
        .setTitle('New session')
        .setIcon('message-square-plus')
        .onClick(() => {
          this.prompt.value = '';
          this.chat.reset();
          this.prompt.focus();
        }),
    );
    if (event !== undefined) showMenuAtMouseEventWithFocus(menu, event);
    else {
      const box = this.send.getBoundingClientRect();
      menu.showAtPosition({ x: box.left, y: box.bottom });
    }
  }
  private submit(): void {
    const { busy, available } = this.chat.state;
    const value = this.prompt.value.trim();
    if (busy || !available || value === '') return;
    this.prompt.value = '';
    this.chat.send(value).catch((cause: unknown) => {
      this.messages.createEl('p', {
        text: cause instanceof Error ? cause.message : 'Could not send message.',
        attr: { role: 'alert' },
      });
    });
  }
  private tab(tab: number): void {
    this.tabs.forEach((b, i) => {
      b.setAttribute('aria-pressed', String(tab === i));
      b.toggleClass('is-active', tab === i);
    });
    this.previewHost.hidden = tab !== 0;
    this.chatHost.hidden = tab !== 1;
    if (tab === 1) this.updateChat();
  }
  private updateChat(): void {
    const state = this.chat.state;
    this.messages.empty();
    for (const m of state.messages) {
      const message = this.messages.createEl('p');
      message.createEl('strong', { text: m.role === 'assistant' ? 'Assistant' : 'You' });
      message.createDiv({ text: m.text });
    }
    if (state.error !== undefined)
      this.messages.createEl('p', { text: state.error, attr: { role: 'alert' } });
    this.messages.scrollTop = this.messages.scrollHeight;
    this.provider.hidden = state.available;
    this.send.setAttribute('aria-disabled', String(state.busy || !state.available));
    this.send.setAttribute('aria-busy', String(state.busy));
    this.context.empty();
    const rule = this.rule;
    if (!this.editing || rule === undefined) return;
    const attached = state.ruleId === rule.id;
    const label = attached ? 'Remove rule from context' : 'Attach current rule';
    const name = rule.name === '' ? 'Untitled rule' : rule.name;
    const button = this.context.createEl('button', {
      cls: 'abyss-filter-chip',
      text: attached ? `${name} ×` : label,
      attr: { 'aria-label': label, title: label },
    });
    button.onclick = () => {
      this.prompt.value = '';
      this.chat.attach(attached ? undefined : rule.id);
    };
  }
  setRule(rule: RuleDefinition | undefined, editing: boolean): void {
    const old = this.rule;
    const changed = old?.id !== rule?.id;
    const scopeChanged = changed || editing !== this.editing;
    this.rule = rule;
    this.editing = editing;
    if (scopeChanged) {
      this.changeContext(editing ? rule?.id : undefined);
    }
    if (changed) this.resetSample();
    this.updateChat();
    if (old !== rule) this.preview();
  }
  private changeContext(scope: string | undefined): void {
    this.prompt.value = '';
    const state = this.chat.state;
    if (scope === undefined && state.ruleId === undefined && state.busy) this.chat.reset();
    this.chat.attach(scope);
  }
  private resetSample(): void {
    this.edits = {};
    this.sample.open = false;
    this.last = undefined;
    this.sample.querySelector('fieldset')?.remove();
  }
  private preview(): void {
    this.pending?.abort();
    this.pending = undefined;
    const rule = this.rule;
    this.sample.hidden = rule === undefined;
    if (rule === undefined) {
      this.comparison.setText('Open a rule to preview its changes.');
      return;
    }
    const issue = validateRule(rule, this.services.statuses())[0];
    if (issue !== undefined) {
      this.comparison.setText(issue.message);
      this.sample.hidden = true;
      return;
    }
    const controller = new AbortController();
    this.pending = controller;
    this.services
      .preview(rule, controller.signal, this.edits)
      .then((result) => {
        if (controller.signal.aborted) return;
        this.last = result;
        this.comparison.empty();
        renderRuleComparison(this.comparison, rule, result);
        if (this.sample.open && this.sample.querySelector('fieldset') === null) this.sampleFields();
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          this.comparison.setText(
            cause instanceof Error ? cause.message : 'Could not preview rule.',
          );
      });
  }
  private sampleFields(): void {
    const previous = this.sample.querySelector('fieldset');
    previous?.remove();
    if (this.last === undefined) return;
    const fieldset = this.sample.createEl('fieldset');
    for (const fact of this.last.before) {
      const row = fieldset.createDiv({ cls: 'abyss-rule-section' });
      row.createEl('strong', { text: fact.title });
      for (const field of ['title', 'description', 'comment'] as const) {
        const label = row.createEl('label', { text: field[0]?.toUpperCase() + field.slice(1) });
        const input = label.createEl('input', {
          attr: { 'aria-label': `Sample ${fact.id} ${field}` },
        });
        input.value = field === 'comment' ? (fact.comments[0]?.text ?? '') : (fact[field] ?? '');
        input.oninput = () => {
          this.edits = {
            ...this.edits,
            [fact.id]: { ...this.edits[fact.id], [field]: input.value },
          };
          this.preview();
        };
      }
    }
  }
  dispose(): void {
    this.pending?.abort();
    this.off();
    this.chat.dispose();
    this.root.remove();
  }
}
