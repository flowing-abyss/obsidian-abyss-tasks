import { Setting, type DropdownComponent } from 'obsidian';
import type { ChatGptPlan, ChatGptPlanState } from '../../ai/providers/ChatGptPlan';
import type { ProviderModel } from '../../ai/providers/ProviderModelCatalog';
import { ProviderFailure, providerFailure } from '../../ai/providers/providerFailure';
import { uiText } from '../../languages/messages';
import { preserveSettingsScroll } from '../settingsRenderState';

type PlanPort = Pick<ChatGptPlan, 'state' | 'select' | 'signIn' | 'signOut' | 'list'>;
interface PlanControls {
  readonly signal: AbortSignal;
  readonly model: string;
  readonly selectModel: (value: string) => void;
  readonly refresh: () => void;
}
type StartAction = (work: () => Promise<void>, label: string, clearModel?: boolean) => void;
export function renderChatGptPlanControls(
  container: HTMLElement,
  plan: PlanPort | undefined,
  controls: PlanControls,
): void {
  const account = new Setting(container).setName(uiText('account'));
  let state: ChatGptPlanState | undefined;
  try {
    state = plan?.state();
  } catch (error) {
    account.setDesc(providerFailure(error).displayMessage);
    return;
  }
  if (plan === undefined || state?.desktop !== true) {
    account.setDesc(new ProviderFailure('plan-desktop').displayMessage);
    return;
  }
  const run = accountAction(account, controls);
  renderAccounts(account, { plan, state, signal: controls.signal, run });
  if (!state.ready) return;
  account.addButton((button) =>
    button.setButtonText(uiText('manageUsage')).onClick(() => {
      container.ownerDocument.defaultView?.open(
        'https://chatgpt.com/settings/usage',
        '_blank',
        'noopener,noreferrer',
      );
    }),
  );
  const row = new Setting(container).setName(uiText('model'));
  row.addDropdown((dropdown) => {
    renderModels(row, dropdown, plan, controls);
  });
}
function accountAction(account: Setting, controls: PlanControls): StartAction {
  let busy = false;
  const setBusy = (next: boolean): void => {
    busy = next;
    for (const control of account.controlEl.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
      'button, select',
    ))
      control.disabled = next;
  };
  return (work, label, clearModel = false) => {
    if (busy) return;
    setBusy(true);
    preserveSettingsScroll(account.settingEl, () => {
      account.setDesc(label);
    });
    void work().then(
      () => {
        if (controls.signal.aborted) return;
        if (clearModel) controls.selectModel('');
        controls.refresh();
      },
      (cause) => {
        if (controls.signal.aborted) return;
        const error = providerFailure(cause);
        if (error.code === 'plan-revoke') {
          const container = account.settingEl.parentElement;
          controls.refresh();
          if (container !== null)
            preserveSettingsScroll(container, () => {
              new Setting(container).setDesc(error.displayMessage);
            });
          return;
        }
        setBusy(false);
        preserveSettingsScroll(account.settingEl, () => {
          account.setDesc(error.displayMessage);
        });
      },
    );
  };
}
function renderAccounts(
  row: Setting,
  context: { plan: PlanPort; state: ChatGptPlanState; signal: AbortSignal; run: StartAction },
): void {
  const { plan, state, signal, run } = context;
  if (state.accounts.length > 0) {
    row.addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute('aria-label', uiText('subscriptionAccount'));
      for (const profile of state.accounts) dropdown.addOption(profile.client, profile.label);
      dropdown.setValue(state.active ?? '').onChange((value) => {
        run(() => plan.select(value, signal), uiText('switchingAccounts'), true);
      });
    });
    row.addButton((button) =>
      button.setButtonText(uiText('addAccount')).onClick(() => {
        run(() => plan.signIn(undefined, signal), uiText('waitingForBrowserSignIn'), true);
      }),
    );
  }
  if (state.ready) row.setDesc(uiText('usingYourSubscription'));
  else {
    row.setDesc(
      state.connected
        ? uiText('allowAbyssTasksToUseThisChatgpt')
        : uiText('useYourChatgptPlanForCommandsYour'),
    );
    row.addButton((button) =>
      button
        .setButtonText(state.connected ? uiText('enablePlanUsage') : uiText('continueWithChatgpt'))
        .setCta()
        .onClick(() => {
          run(
            () => plan.signIn(state.active ?? undefined, signal),
            uiText('waitingForBrowserSignIn'),
          );
        }),
    );
  }
  if (state.connected)
    row.addButton((button) =>
      button.setButtonText(uiText('signOut')).onClick(() => {
        run(() => plan.signOut(signal, state.active), uiText('signingOut'));
      }),
    );
}
function renderModels(
  row: Setting,
  dropdown: DropdownComponent,
  plan: PlanPort,
  controls: PlanControls,
): void {
  let current = controls.model;
  dropdown.selectEl.setAttribute('aria-label', uiText('agentModel'));
  dropdown
    .setDisabled(true)
    .addOption('', uiText('chooseAModel'))
    .onChange((value) => {
      if (value !== '') {
        current = value;
        controls.selectModel(value);
      }
    });
  let ticket = 0;
  const load = (): void => {
    const sequence = ++ticket;
    preserveSettingsScroll(row.settingEl, () => {
      row.setDesc(uiText('loadingModels'));
    });
    void plan.list(controls.signal).then(
      (models) => {
        if (controls.signal.aborted || sequence !== ticket) return;
        preserveSettingsScroll(row.settingEl, () => {
          const unavailable = fillPlanModels(row, dropdown, models, current);
          if (unavailable) {
            current = '';
            controls.selectModel('');
          }
        });
      },
      (cause) => {
        if (!controls.signal.aborted && sequence === ticket)
          preserveSettingsScroll(row.settingEl, () => {
            row.setDesc(providerFailure(cause).displayMessage);
          });
      },
    );
  };
  row.addExtraButton((button) =>
    button.setIcon('refresh-cw').setTooltip(uiText('refreshModels')).onClick(load),
  );
  load();
}
function fillPlanModels(
  row: Setting,
  dropdown: DropdownComponent,
  models: readonly ProviderModel[],
  initial: string,
): boolean {
  const selected = dropdown.getValue();
  const saved = selected === '' ? initial : selected;
  dropdown.selectEl.replaceChildren();
  dropdown.addOption('', uiText('chooseAModel'));
  for (const { id, name } of models) dropdown.addOption(id, name);
  const selectable = models.some((model) => model.id === saved);
  dropdown.setValue(selectable ? saved : '').setDisabled(models.length === 0);
  let description = '';
  if (models.length === 0) description = uiText('noModelsAreAvailableForThisAccount');
  else if (saved !== '' && !selectable) description = uiText('theSavedModelIsUnavailableForThis');
  row.setDesc(description);
  return saved !== '' && !selectable;
}
