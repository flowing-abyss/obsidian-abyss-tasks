import english from '../../i18n/en.json';
import type { CalendarSettings } from '../settings/types';
import {
  LocaleService,
  resolveLocale,
  type InterfaceLanguage,
  type LocaleFailure,
  type LocaleId,
  type LocalePack,
  type LocaleStorage,
} from './LocaleService';
import { setMessages, uiText, type UiKey } from './messages';

export const languageNames = { en: 'English', ru: 'Русский', zh: '简体中文' } as const;

interface LanguageOptions {
  settings: Pick<CalendarSettings, 'interfaceLanguage' | 'recognitionLanguages'>;
  version: string;
  host: string;
  storage: LocaleStorage;
  save(): Promise<void>;
  notice(message: string): void;
  refresh(interfaceChanged: boolean): void;
}

const failures: Record<LocaleFailure['reason'], UiKey> = {
  storage: 'couldNotSaveLanguageCheckThePlugin',
  invalid: 'theLanguageFileForLanguageIsInvalid',
  network: 'couldNotDownloadLanguageCheckYourConnection',
  unavailable: 'languageFileUnavailableForLanguage',
};
export function languageFailure(error: LocaleFailure): string {
  return uiText(failures[error.reason], { language: languageNames[error.locale] });
}

export class LanguageController {
  readonly service: LocaleService;
  private active: LocalePack | undefined;
  private disposed = false;

  constructor(private readonly options: LanguageOptions) {
    this.service = new LocaleService({
      storage: options.storage,
      version: options.version,
      onFailure: (error, explicit) => {
        if (explicit) options.notice(languageFailure(error));
        else console.warn('[abyss-tasks] Language unavailable', error.locale, error.reason);
      },
      onChange: () => {
        this.refresh();
      },
    });
  }
  get settings(): LanguageOptions['settings'] {
    return this.options.settings;
  }
  private effective(): LocaleId {
    const language = this.settings.interfaceLanguage;
    return language === 'auto' ? resolveLocale(this.options.host) : language;
  }

  async start(): Promise<void> {
    const id = this.effective();
    if (this.include(id)) await this.persist();
    if (!this.disposed) await this.service.start(id, this.settings.recognitionLanguages);
  }

  private include(id: LocaleId): boolean {
    if (this.settings.recognitionLanguages.includes(id)) return false;
    this.settings.recognitionLanguages.push(id);
    return true;
  }

  private async persist(): Promise<void> {
    try {
      await this.options.save();
    } catch {
      if (!this.disposed) this.options.notice(uiText('couldNotSaveLanguageSettings'));
    }
  }

  private refresh(): void {
    if (this.disposed) return;
    const changed = this.active !== this.service.current;
    this.active = this.service.current;
    setMessages(this.active, this.settings.interfaceLanguage === 'en');
    this.options.refresh(changed);
  }

  async select(language: InterfaceLanguage): Promise<void> {
    this.settings.interfaceLanguage = language;
    const id = this.effective();
    this.include(id);
    await Promise.all([this.persist(), this.service.change(id)]);
    this.refresh();
  }

  async add(id: LocaleId): Promise<void> {
    if (!this.include(id)) return;
    await Promise.all([this.persist(), this.service.add(id)]);
    this.refresh();
  }

  async remove(id: LocaleId): Promise<void> {
    if (id === 'en' || id === this.service.locale) return;
    this.settings.recognitionLanguages = this.settings.recognitionLanguages.filter(
      (value) => value !== id,
    );
    await Promise.all([this.persist(), this.service.remove(id)]);
    this.refresh();
  }

  inputLanguages(): {
    languages: Array<Pick<LocalePack, 'locale' | 'dates' | 'recurrence'> | { locale: LocaleId }>;
  } {
    const languages: Array<
      Pick<LocalePack, 'locale' | 'dates' | 'recurrence'> | { locale: LocaleId }
    > = [{ locale: 'en', dates: english.dates, recurrence: english.recurrence }];
    for (const id of this.settings.recognitionLanguages) {
      const pack = this.service.packs.get(id);
      if (pack !== undefined) languages.push(pack);
      else if (id === 'ru') languages.push({ locale: id });
    }
    return { languages };
  }

  dispose(): void {
    this.disposed = true;
    this.service.dispose();
    setMessages(undefined);
  }
}
