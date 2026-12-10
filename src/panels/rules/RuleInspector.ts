import { Menu, setIcon } from 'obsidian';
import type {
  RuleChatApi,
  RuleChatMessage,
  RulesPanelServices,
} from '../../rules/RulesPanelServices';
import type { PreviewEdits } from '../../rules/rulePreview';
import type { RuleDefinition } from '../../rules/ruleSchema';
import { validateRule } from '../../rules/ruleValidation';
import type { RulePreview } from '../../rules/ruleWork';
import { writeAttribute, writeIcon, writeText } from '../../ui/guardedDomWrites';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';
import { createToolbarButton, setToolbarAction } from '../../ui/toolbarButton';
import { renderRuleComparison } from './ruleComparison';

// Keep model-provided text inert. Only inline code and bold have presentation here.
function renderMessage(host: HTMLElement, message: RuleChatMessage): void {
  if (message.role === 'user') {
    host.setText(message.text);
    return;
  }
  for (const [index, part] of message.text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/u).entries()) {
    if (index % 2 === 0) host.appendText(part);
    else if (part.startsWith('`')) host.createEl('code', { text: part.slice(1, -1) });
    else host.createEl('strong', { text: part.slice(2, -2) });
  }
}

export class RuleInspector {
  private rule_abyssPrivate: RuleDefinition | undefined;
  private editing_abyssPrivate = false;
  private readonly chat_abyssPrivate: RuleChatApi;
  private readonly off: () => void;
  private readonly root_abyssPrivate: HTMLElement;
  private readonly previewHost_abyssPrivate: HTMLElement;
  private readonly comparison_abyssPrivate: HTMLElement;
  private readonly sample_abyssPrivate: HTMLDetailsElement;
  private readonly chatHost_abyssPrivate: HTMLElement;
  private readonly messages_abyssPrivate: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly status: HTMLElement;
  private readonly error: HTMLElement;
  private readonly context_abyssPrivate: HTMLButtonElement;
  private readonly contextLabel_abyssPrivate: HTMLElement;
  private readonly contextIcon_abyssPrivate: HTMLElement;
  private transcript_abyssPrivate: readonly RuleChatMessage[] | undefined;
  private rendered_abyssPrivate = 0;
  private readonly prompt_abyssPrivate: HTMLTextAreaElement;
  private readonly provider_abyssPrivate: HTMLButtonElement;
  private readonly send_abyssPrivate: HTMLButtonElement;
  private readonly tabs: HTMLButtonElement[];
  private pending_abyssPrivate: AbortController | undefined;
  private edits_abyssPrivate: PreviewEdits = {};
  private last: RulePreview | undefined;
  constructor(
    host: HTMLElement,
    private readonly services_abyssPrivate: RulesPanelServices,
    actions: { configure(): void; applied(id: string): void; editor: symbol; chatTab: boolean },
    private detached_abyssPrivate: string | undefined,
  ) {
    this.chat_abyssPrivate = services_abyssPrivate.createChat((id) => {
      actions.applied(id);
    }, actions.editor);
    this.root_abyssPrivate = host.createDiv({ cls: 'abyss-rule-inspector' });
    this.tabs = this.createTabs_abyssPrivate();
    this.previewHost_abyssPrivate = this.root_abyssPrivate.createDiv({
      cls: 'abyss-rule-preview abyss-center-scroll',
    });
    this.comparison_abyssPrivate = this.previewHost_abyssPrivate.createDiv({
      attr: { 'aria-live': 'polite' },
    });
    this.sample_abyssPrivate = this.previewHost_abyssPrivate.createEl('details');
    this.sample_abyssPrivate.createEl('summary', {
      text: 'Edit sample',
      attr: { 'aria-label': 'Edit sample' },
    });
    this.sample_abyssPrivate.ontoggle = () => {
      if (this.sample_abyssPrivate.open) this.sampleFields_abyssPrivate();
    };
    this.chatHost_abyssPrivate = this.root_abyssPrivate.createDiv({ cls: 'abyss-rule-chat' });
    const scroll = this.chatHost_abyssPrivate.createDiv({ cls: 'abyss-center-scroll' });
    this.hint = scroll.createDiv({ cls: 'abyss-center-empty' });
    this.messages_abyssPrivate = scroll.createDiv({
      attr: { role: 'log', 'aria-label': 'Conversation' },
    });
    this.status = scroll.createDiv({ cls: 'abyss-command-phase', attr: { role: 'status' } });
    this.error = scroll.createDiv({ attr: { role: 'alert' } });
    this.provider_abyssPrivate = this.chatHost_abyssPrivate.createEl('button', {
      text: 'Connect provider',
      attr: { type: 'button', 'aria-label': 'Connect provider' },
    });
    this.provider_abyssPrivate.onclick = () => {
      actions.configure();
    };
    const composer = this.chatHost_abyssPrivate.createDiv({
      cls: 'abyss-rule-composer abyss-capture-input-shell',
    });
    this.context_abyssPrivate = composer.createEl('button', {
      cls: 'abyss-filter-chip',
      attr: { type: 'button' },
    });
    setIcon(this.context_abyssPrivate.createSpan(), 'workflow');
    this.contextLabel_abyssPrivate = this.context_abyssPrivate.createSpan();
    this.contextIcon_abyssPrivate = this.context_abyssPrivate.createSpan();
    this.context_abyssPrivate.onclick = () => {
      this.toggleAttachment();
    };
    this.prompt_abyssPrivate = composer.createEl('textarea', {
      cls: 'abyss-capture-input',
      attr: {
        'aria-label': 'Message',
        placeholder: 'Message the rule assistant…',
        maxlength: '4000',
        rows: '2',
      },
    });
    this.send_abyssPrivate = createToolbarButton(
      composer.createDiv({ cls: 'abyss-command-toolbar' }),
      'Send',
      'arrow-up',
    );
    this.send_abyssPrivate.setAttribute('aria-haspopup', 'menu');
    this.bindComposer_abyssPrivate();
    this.off = this.chat_abyssPrivate.subscribe(() => {
      this.updateChat_abyssPrivate();
    });
    this.tab(actions.chatTab ? 1 : 0);
    this.preview_abyssPrivate();
    this.updateChat_abyssPrivate();
  }
  private createTabs_abyssPrivate(): HTMLButtonElement[] {
    const header = this.root_abyssPrivate.createDiv({
      cls: 'abyss-center-header abyss-rule-tabs',
      attr: { role: 'group', 'aria-label': 'Rule details' },
    });
    return ['Task preview', 'Chat'].map((name, i) => {
      const btn = header.createEl('button', {
        cls: 'clickable-icon',
        attr: { 'aria-label': name, type: 'button' },
      });
      setIcon(btn.createSpan(), i === 0 ? 'list-todo' : 'message-square');
      btn.createSpan({ text: name });
      btn.onclick = () => {
        this.tab(i);
      };
      return btn;
    });
  }
  private bindComposer_abyssPrivate(): void {
    this.send_abyssPrivate.onclick = () => {
      if (this.chat_abyssPrivate.state.busy) this.chat_abyssPrivate.stop();
      else this.submit();
    };
    this.prompt_abyssPrivate.oninput = () => {
      this.chat_abyssPrivate.setDraft(this.prompt_abyssPrivate.value);
    };
    this.prompt_abyssPrivate.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    };
    this.send_abyssPrivate.oncontextmenu = (e) => {
      e.preventDefault();
      this.menu(e);
    };
    this.send_abyssPrivate.onkeydown = (e) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        this.menu();
      }
    };
  }
  get detachedRuleId(): string | undefined {
    return this.detached_abyssPrivate;
  }
  private toggleAttachment(): void {
    if (this.chat_abyssPrivate.state.ruleId === undefined) {
      this.detached_abyssPrivate = undefined;
      this.chat_abyssPrivate.attach(this.rule_abyssPrivate?.id);
    } else {
      this.detached_abyssPrivate = this.rule_abyssPrivate?.id;
      this.chat_abyssPrivate.detach();
    }
  }
  get chatVisible(): boolean {
    return this.chatHost_abyssPrivate.hidden === false;
  }
  private menu(event?: MouseEvent): void {
    const menu = new Menu().addItem((i) =>
      i
        .setTitle('New session')
        .setIcon('message-square-plus')
        .onClick(() => {
          this.chat_abyssPrivate.reset();
          this.prompt_abyssPrivate.focus();
        }),
    );
    if (event !== undefined) showMenuAtMouseEventWithFocus(menu, event);
    else {
      const box = this.send_abyssPrivate.getBoundingClientRect();
      menu.showAtPosition({ x: box.left, y: box.bottom });
    }
  }
  private submit(): void {
    const { busy, available } = this.chat_abyssPrivate.state;
    const value = this.prompt_abyssPrivate.value.trim();
    if (busy || !available || value === '') return;
    this.chat_abyssPrivate.send(value).catch(() => {
      this.error.setText('Could not send this message. Try again.');
    });
  }
  private tab(tab: number): void {
    this.tabs.forEach((b, i) => {
      b.setAttribute('aria-pressed', String(tab === i));
      b.toggleClass('is-active', tab === i);
    });
    this.previewHost_abyssPrivate.hidden = tab !== 0;
    this.chatHost_abyssPrivate.hidden = tab !== 1;
    if (tab === 1) this.updateChat_abyssPrivate();
  }
  private updateChat_abyssPrivate(): void {
    const { messages, busy, stopped, ruleId, draft, available, error } =
      this.chat_abyssPrivate.state;
    this.renderTranscript_abyssPrivate(messages);
    this.renderContext_abyssPrivate(ruleId);
    this.hint.hidden = messages.length > 0;
    writeText(
      this.hint,
      ruleId !== undefined
        ? 'Ask about this rule or describe a change.'
        : 'Describe a rule you want to create.',
    );
    const idleStatus = stopped ? 'Response stopped.' : '';
    writeText(this.status, busy ? 'Thinking…' : idleStatus);
    writeText(this.error, error ?? '');
    if (this.prompt_abyssPrivate.value !== draft) this.prompt_abyssPrivate.value = draft;
    this.provider_abyssPrivate.hidden = available;
    setToolbarAction(this.send_abyssPrivate, busy ? 'Stop' : 'Send', busy ? 'square' : 'arrow-up');
    writeAttribute(
      this.send_abyssPrivate,
      'aria-disabled',
      String(!busy && (!available || draft.trim() === '')),
    );
    writeAttribute(this.send_abyssPrivate, 'aria-busy', String(busy));
  }
  private renderTranscript_abyssPrivate(messages: readonly RuleChatMessage[]): void {
    if (this.transcript_abyssPrivate !== messages) {
      this.messages_abyssPrivate.empty();
      this.rendered_abyssPrivate = 0;
      this.transcript_abyssPrivate = messages;
    }
    if (this.rendered_abyssPrivate === messages.length) return;
    const scroll = this.messages_abyssPrivate.parentElement;
    const atBottom =
      scroll !== null && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 24;
    for (const message of messages.slice(this.rendered_abyssPrivate)) {
      const row = this.messages_abyssPrivate.createDiv({ cls: 'abyss-rule-message' });
      row.createDiv({
        cls: 'abyss-command-scope-label',
        text: message.role === 'assistant' ? 'Assistant' : 'You',
      });
      renderMessage(row.createDiv(), message);
    }
    this.rendered_abyssPrivate = messages.length;
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
  }
  private renderContext_abyssPrivate(ruleId: string | undefined): void {
    this.context_abyssPrivate.hidden =
      !this.editing_abyssPrivate || this.rule_abyssPrivate === undefined;
    if (!this.context_abyssPrivate.hidden && this.rule_abyssPrivate !== undefined) {
      const attached = ruleId === this.rule_abyssPrivate.id;
      const label = attached ? 'Remove rule from context' : 'Attach current rule';
      const name =
        this.rule_abyssPrivate.name === '' ? 'Untitled rule' : this.rule_abyssPrivate.name;
      writeText(this.contextLabel_abyssPrivate, attached ? name : label);
      writeIcon(this.contextIcon_abyssPrivate, attached ? 'x' : 'plus');
      writeAttribute(this.context_abyssPrivate, 'aria-label', label);
      writeAttribute(this.context_abyssPrivate, 'title', label);
    }
  }
  setRule(rule: RuleDefinition | undefined, editing: boolean): void {
    const old = this.rule_abyssPrivate;
    const id = rule?.id;
    const changed = old?.id !== id;
    const scopeChanged = changed || editing !== this.editing_abyssPrivate;
    this.rule_abyssPrivate = rule;
    this.editing_abyssPrivate = editing;
    if (scopeChanged) {
      if (id !== this.detached_abyssPrivate) this.detached_abyssPrivate = undefined;
      this.chat_abyssPrivate.attach(
        editing && this.detached_abyssPrivate === undefined ? id : undefined,
      );
    }
    if (changed) this.resetSample_abyssPrivate();
    this.updateChat_abyssPrivate();
    if (old !== rule) this.preview_abyssPrivate();
  }
  private resetSample_abyssPrivate(): void {
    this.edits_abyssPrivate = {};
    this.sample_abyssPrivate.open = false;
    this.last = undefined;
    this.sample_abyssPrivate.querySelector('fieldset')?.remove();
  }
  private preview_abyssPrivate(): void {
    this.pending_abyssPrivate?.abort();
    this.pending_abyssPrivate = undefined;
    const rule = this.rule_abyssPrivate;
    this.sample_abyssPrivate.hidden = rule === undefined;
    if (rule === undefined) {
      this.comparison_abyssPrivate.setText('Open a rule to preview its changes.');
      return;
    }
    const issue = validateRule(rule, this.services_abyssPrivate.statuses())[0];
    if (issue !== undefined) {
      this.comparison_abyssPrivate.setText(issue.message);
      this.sample_abyssPrivate.hidden = true;
      return;
    }
    const controller = new AbortController();
    this.pending_abyssPrivate = controller;
    this.services_abyssPrivate
      .preview(rule, controller.signal, this.edits_abyssPrivate)
      .then((result) => {
        if (controller.signal.aborted) return;
        this.last = result;
        this.comparison_abyssPrivate.empty();
        renderRuleComparison(this.comparison_abyssPrivate, rule, result);
        if (
          this.sample_abyssPrivate.open &&
          this.sample_abyssPrivate.querySelector('fieldset') === null
        )
          this.sampleFields_abyssPrivate();
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          this.comparison_abyssPrivate.setText(
            cause instanceof Error ? cause.message : 'Could not preview rule.',
          );
      });
  }
  private sampleFields_abyssPrivate(): void {
    const previous = this.sample_abyssPrivate.querySelector('fieldset');
    previous?.remove();
    if (this.last === undefined) return;
    const fieldset = this.sample_abyssPrivate.createEl('fieldset');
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
          this.edits_abyssPrivate = {
            ...this.edits_abyssPrivate,
            [fact.id]: { ...this.edits_abyssPrivate[fact.id], [field]: input.value },
          };
          this.preview_abyssPrivate();
        };
      }
    }
  }
  dispose(): void {
    this.pending_abyssPrivate?.abort();
    this.off();
    this.chat_abyssPrivate.dispose();
    this.root_abyssPrivate.remove();
  }
}
