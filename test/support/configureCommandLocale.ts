import russian from '../../i18n/ru.json';
import { setMessages } from '../../src/languages/messages';

export function configureCommandLocale(locale: string): void {
  setMessages(locale.startsWith('ru') ? russian : undefined);
}
