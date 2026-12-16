import { ExtraButtonComponent, Menu, Setting } from 'obsidian';
import { languageFailure, type LanguageController } from '../../languages/LanguageController';
import {
  isLocaleId,
  languageRegistry,
  localeIds,
  type LocaleId,
} from '../../languages/LocaleService';
import { uiText } from '../../languages/messages';

function renderLanguage(
  row: Setting,
  id: LocaleId,
  active: boolean,
  controller: LanguageController,
): void {
  const { service } = controller;
  const language = languageRegistry[id].name;
  const pending = service.pending.has(id);
  const failure = pending ? undefined : service.errors.get(id);
  let group: HTMLElement | undefined;
  if (pending || failure !== undefined) {
    group = row.descEl.createDiv({ cls: 'setting-item-control' });
    group.createSpan({
      text:
        failure === undefined
          ? uiText('downloadingLanguage', { language })
          : languageFailure(failure),
    });
    if (failure !== undefined) {
      new ExtraButtonComponent(group)
        .setIcon('refresh-cw')
        .setTooltip(uiText('retryLanguage', { language }))
        .onClick(() => service.retry(id));
    }
  }
  if (active) {
    group = row.controlEl.createDiv({ cls: 'multi-select-pill abyss-language-chip' });
    group.createSpan({ text: language });
  }
  if (group === undefined || id === 'en' || id === service.locale) return;
  new ExtraButtonComponent(group)
    .setIcon('x')
    .setTooltip(uiText('removeLanguage', { language }))
    .onClick(() => controller.remove(id))
    .extraSettingsEl.setAttribute('role', 'button');
}

function renderRecognition(row: Setting, controller: LanguageController): void {
  row.infoEl.addClass('abyss-language-label');
  row.controlEl.addClass('abyss-languages');
  const active = new Set(controller.inputLanguages().languages.map(({ locale }) => locale));
  const available: LocaleId[] = [];
  for (const id of localeIds) {
    if (controller.settings.recognitionLanguages.includes(id)) {
      renderLanguage(row, id, active.has(id), controller);
    } else available.push(id);
  }
  if (available.length === 0) return;
  row.addExtraButton((button) => {
    const anchor = button.extraSettingsEl;
    anchor.setAttribute('role', 'button');
    anchor.setAttribute('aria-haspopup', 'menu');
    button
      .setIcon('plus')
      .setTooltip(uiText('addLanguage'))
      .onClick(() => {
        const menu = new Menu().setNoIcon();
        for (const id of available) {
          menu.addItem((item) =>
            item.setTitle(languageRegistry[id].name).onClick(() => controller.add(id)),
          );
        }
        const { left, bottom } = anchor.getBoundingClientRect();
        menu.showAtPosition({ x: left, y: bottom }, anchor.ownerDocument);
      });
  });
}

export function renderLanguageSettings(host: HTMLElement, controller: LanguageController): void {
  new Setting(host)
    .setName(uiText('interfaceLanguage'))
    .setDesc(uiText('languageFilesDownloadFromGithubOnFirst'))
    .addDropdown((dropdown) =>
      dropdown
        .addOptions({
          auto: uiText('followObsidian'),
          ...Object.fromEntries(localeIds.map((id) => [id, languageRegistry[id].name])),
        })
        .setValue(controller.settings.interfaceLanguage)
        .onChange(async (value) => {
          if (value === 'auto' || isLocaleId(value)) await controller.select(value);
        }),
    );
  renderRecognition(new Setting(host).setName(uiText('taskRecognitionLanguages')), controller);
}
