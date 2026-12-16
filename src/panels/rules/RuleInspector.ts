import { Menu } from 'obsidian';
import { uiText } from '../../languages/messages';
import type { RuleDefinition } from '../../rules/ruleSchema';
import type {
  RuleChatApi,
  RuleChatMessage,
  RulesPanelServices,
} from '../../rules/RulesPanelServices';
import { validateRule } from '../../rules/ruleValidation';
import {
  labelWithElement,
  writeAttribute,
  writeIcon,
  writeOptionalAttribute,
  writeText,
} from '../../ui/guardedDomWrites';
import { showMenuAtMouseEventWithFocus } from '../../ui/nativeMenuFocus';
import { createToolbarButton, setToolbarAction } from '../../ui/toolbarButton';
import { ViewModeSwitcher } from '../../ui/ViewModeSwitcher';
import { nameRuleControl, writeRuleIcon } from './ruleChoicePicker';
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

function addPreviewNotes(host: HTMLElement): void {
  const label = host.createSpan({ text: uiText('howRulesRun'), attr: { hidden: '' } });
  const notes = host.createEl('ul', {
    cls: 'abyss-rule-notes abyss-rule-clauses abyss-rule-hint',
  });
  labelWithElement(notes, label);
  for (const [icon, text] of [
    ['power', uiText('enabledRulesCheckExistingTasksAtStartup')],
    ['list-ordered', uiText('taskEditsRunMatchingRulesInList')],
    ['scan-search', uiText('oneRuleCanChangeManyTasksCheck')],
  ] as const) {
    const row = notes.createEl('li', { cls: 'abyss-rule-clause' });
    writeIcon(row.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
    row.createSpan({ text });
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
  private readonly chatHost_abyssPrivate: HTMLElement;
  private readonly messages_abyssPrivate: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly status: HTMLElement;
  private readonly error: HTMLElement;
  private readonly context_abyssPrivate: HTMLButtonElement;
  private readonly contextLabel_abyssPrivate: HTMLElement;
  private readonly contextIcon_abyssPrivate: HTMLElement;
  private readonly ruleIcon: HTMLElement;
  private transcript_abyssPrivate: readonly RuleChatMessage[] | undefined;
  private rendered_abyssPrivate = 0;
  private readonly prompt_abyssPrivate: HTMLTextAreaElement;
  private readonly provider_abyssPrivate: HTMLButtonElement;
  private readonly send_abyssPrivate: HTMLButtonElement;
  private readonly tabs: ViewModeSwitcher<'preview' | 'chat'>;
  private pending_abyssPrivate: AbortController | undefined;
  private previewSignature: string | undefined;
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
    addPreviewNotes(this.previewHost_abyssPrivate);
    this.chatHost_abyssPrivate = this.root_abyssPrivate.createDiv({ cls: 'abyss-rule-chat' });
    const scroll = this.chatHost_abyssPrivate.createDiv({ cls: 'abyss-center-scroll' });
    this.hint = scroll.createDiv({ cls: 'abyss-center-empty' });
    this.messages_abyssPrivate = scroll.createDiv({
      attr: { role: 'log' },
    });
    nameRuleControl(this.messages_abyssPrivate, uiText('conversation'), scroll);
    this.status = scroll.createDiv({ cls: 'abyss-command-phase', attr: { role: 'status' } });
    this.error = scroll.createDiv({ attr: { role: 'alert' } });
    this.provider_abyssPrivate = this.chatHost_abyssPrivate.createEl('button', {
      text: uiText('connectProvider'),
      attr: { type: 'button' },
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
    this.ruleIcon = this.context_abyssPrivate.createSpan({ attr: { 'aria-hidden': 'true' } });
    this.contextLabel_abyssPrivate = this.context_abyssPrivate.createSpan();
    this.contextIcon_abyssPrivate = this.context_abyssPrivate.createSpan();
    this.context_abyssPrivate.onclick = () => {
      this.toggleAttachment();
    };
    this.prompt_abyssPrivate = composer.createEl('textarea', {
      cls: 'abyss-capture-input',
      attr: {
        placeholder: uiText('messageTheRuleAssistant'),
        maxlength: '4000',
        rows: '2',
      },
    });
    nameRuleControl(this.prompt_abyssPrivate, uiText('message'), composer);
    this.send_abyssPrivate = createToolbarButton(
      composer.createDiv({ cls: 'abyss-command-toolbar' }),
      uiText('send'),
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
  private createTabs_abyssPrivate(): ViewModeSwitcher<'preview' | 'chat'> {
    return new ViewModeSwitcher(
      this.root_abyssPrivate.createDiv({ cls: 'abyss-center-header' }),
      uiText('ruleDetails'),
      [
        { value: 'preview', label: uiText('taskPreview') },
        { value: 'chat', label: uiText('chat') },
      ] as const,
      {
        family: 'abyss-rule-tab',
        groupTooltip: false,
        onSelect: (value) => {
          this.tab(value === 'preview' ? 0 : 1);
        },
      },
    );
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
        .setTitle(uiText('newSession'))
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
      this.error.setText(uiText('couldNotSendThisMessageTryAgain'));
    });
  }
  private tab(tab: number): void {
    this.tabs.update(tab === 0 ? 'preview' : 'chat');
    this.previewHost_abyssPrivate.hidden = tab !== 0;
    this.chatHost_abyssPrivate.hidden = tab !== 1;
    if (tab === 1) this.updateChat_abyssPrivate();
    else if (this.rule_abyssPrivate !== undefined && this.previewSignature === undefined)
      this.preview_abyssPrivate();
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
        ? uiText('askAboutThisRuleOrDescribeA')
        : uiText('describeARuleYouWantToCreate'),
    );
    const idleStatus = stopped ? uiText('responseStopped') : '';
    writeText(this.status, busy ? uiText('thinking') : idleStatus);
    writeText(this.error, error ?? '');
    if (this.prompt_abyssPrivate.value !== draft) this.prompt_abyssPrivate.value = draft;
    this.provider_abyssPrivate.hidden = available;
    setToolbarAction(
      this.send_abyssPrivate,
      busy ? uiText('stop') : uiText('send'),
      busy ? 'square' : 'arrow-up',
    );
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
        text: message.role === 'assistant' ? uiText('assistant') : uiText('you'),
      });
      renderMessage(row.createDiv(), message);
    }
    this.rendered_abyssPrivate = messages.length;
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
  }
  private renderContext_abyssPrivate(ruleId: string | undefined): void {
    const rule = this.rule_abyssPrivate;
    if (!this.editing_abyssPrivate || rule === undefined) {
      this.context_abyssPrivate.hidden = true;
      return;
    }
    this.context_abyssPrivate.hidden = false;
    const attached = ruleId === rule.id;
    const label = attached ? uiText('removeRuleFromContext') : uiText('attachCurrentRule');
    const name = rule.name === '' ? uiText('untitledRule') : rule.name;
    writeText(this.contextLabel_abyssPrivate, attached ? name : label);
    writeIcon(this.contextIcon_abyssPrivate, attached ? 'x' : 'plus');
    writeOptionalAttribute(this.context_abyssPrivate, 'aria-label', attached ? label : undefined);
  }
  setRule(rule: RuleDefinition | undefined, editing: boolean, valid?: boolean): void {
    const id = rule?.id;
    const changed = this.rule_abyssPrivate?.id !== id;
    const scopeChanged = changed || editing !== this.editing_abyssPrivate;
    writeRuleIcon(this.ruleIcon, rule);
    this.rule_abyssPrivate = rule;
    this.editing_abyssPrivate = editing;
    if (scopeChanged) {
      if (id !== undefined && id !== this.detached_abyssPrivate)
        this.detached_abyssPrivate = undefined;
      this.chat_abyssPrivate.attach(
        editing && this.detached_abyssPrivate === undefined ? id : undefined,
      );
    }
    this.updateChat_abyssPrivate();
    this.preview_abyssPrivate(valid, changed ? 'rule' : undefined);
  }
  refreshPreview(valid: boolean): void {
    this.preview_abyssPrivate(valid, 'statuses');
  }
  private preview_abyssPrivate(knownValid?: boolean, change?: 'rule' | 'statuses'): void {
    const rule = this.rule_abyssPrivate;
    if (
      rule === undefined ||
      !(knownValid ?? validateRule(rule, this.services_abyssPrivate.statuses()).length === 0)
    ) {
      this.clearPreview(rule);
      return;
    }
    const signature = JSON.stringify([rule.id, rule.when, rule.then]);
    if (change !== 'statuses' && signature === this.previewSignature) return;
    if (change === 'rule' || this.previewSignature === undefined)
      this.comparison_abyssPrivate.empty();
    this.previewSignature = signature;
    this.pending_abyssPrivate?.abort();
    this.computePreview(rule);
  }
  private clearPreview(rule: RuleDefinition | undefined): void {
    this.pending_abyssPrivate?.abort();
    this.pending_abyssPrivate = undefined;
    this.previewSignature = undefined;
    writeAttribute(this.comparison_abyssPrivate, 'aria-busy', 'false');
    this.comparison_abyssPrivate.setText(
      rule === undefined
        ? uiText('openARuleToPreviewItsChanges')
        : uiText('completeTheHighlightedFieldsToPreviewThis'),
    );
  }
  private computePreview(rule: RuleDefinition): void {
    const controller = new AbortController();
    this.pending_abyssPrivate = controller;
    writeAttribute(this.comparison_abyssPrivate, 'aria-busy', 'true');
    this.services_abyssPrivate
      .preview(rule, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        this.comparison_abyssPrivate.empty();
        renderRuleComparison(this.comparison_abyssPrivate, rule, result);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        this.previewSignature = undefined;
        this.comparison_abyssPrivate.setText(
          cause instanceof Error ? cause.message : uiText('couldNotPreviewRule'),
        );
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        this.pending_abyssPrivate = undefined;
        writeAttribute(this.comparison_abyssPrivate, 'aria-busy', 'false');
      });
  }
  dispose(): void {
    this.pending_abyssPrivate?.abort();
    this.off();
    this.chat_abyssPrivate.dispose();
    this.root_abyssPrivate.remove();
  }
}
