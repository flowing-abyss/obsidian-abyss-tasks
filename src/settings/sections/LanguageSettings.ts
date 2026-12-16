import { Setting } from 'obsidian';
import {
  languageFailure,
  languageNames,
  type LanguageController,
} from '../../languages/LanguageController';
import type { LocaleId } from '../../languages/LocaleService';
import { uiText } from '../../languages/messages';

function renderLanguage(row: Setting, id: LocaleId, controller: LanguageController): void {
  const { service, settings } = controller;
  const language = languageNames[id];
  const included = settings.recognitionLanguages.includes(id);
  const failure = service.errors.get(id);
  row.controlEl.createSpan({ text: language });
  if (service.pending.has(id)) {
    row.controlEl.createSpan({ text: uiText('downloadingLanguage', { language }) });
  } else if (failure !== undefined && included) {
    row.setDesc(languageFailure(failure));
    row.addExtraButton((button) =>
      button
        .setIcon('refresh-cw')
        .setTooltip(uiText('retryLanguage', { language }))
        .onClick(() => service.retry(id)),
    );
  }
  if (id === 'en' || id === service.locale) return;
  if (included) {
    row.addExtraButton((button) =>
      button
        .setIcon('x')
        .setTooltip(uiText('removeLanguage', { language }))
        .onClick(() => controller.remove(id)),
    );
  } else {
    row.addExtraButton((button) =>
      button
        .setIcon('plus')
        .setTooltip(`${uiText('addLanguage')} · ${language}`)
        .onClick(() => controller.add(id)),
    );
  }
}

export function renderLanguageSettings(host: HTMLElement, controller: LanguageController): void {
  new Setting(host)
    .setName(uiText('interfaceLanguage'))
    .setDesc(uiText('languageFilesDownloadFromGithubOnFirst'))
    .addDropdown((dropdown) =>
      dropdown
        .addOptions({ auto: uiText('followObsidian'), ...languageNames })
        .setValue(controller.settings.interfaceLanguage)
        .onChange(async (value) => {
          if (value === 'auto' || value === 'en' || value === 'ru' || value === 'zh')
            await controller.select(value);
        }),
    );
  const row = new Setting(host).setName(uiText('taskRecognitionLanguages'));
  for (const id of ['en', 'ru', 'zh'] as const) renderLanguage(row, id, controller);
}
