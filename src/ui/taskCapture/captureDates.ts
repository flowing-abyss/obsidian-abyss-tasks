import { displayLocale, uiText } from '../../languages/messages';
import { moment } from '../../obsidianMoment';

export function formatDateForCapture(d: string, referenceDate?: string): string {
  const reference = referenceDate === undefined ? moment() : moment(referenceDate, 'YYYY-MM-DD');
  const today = reference.format('YYYY-MM-DD');
  const tomorrow = reference.clone().add(1, 'day').format('YYYY-MM-DD');
  if (d === today) return uiText('today');
  if (d === tomorrow) return uiText('tomorrow');
  const m = moment(d, 'YYYY-MM-DD').locale(displayLocale(moment.locale()));
  const diff = m.diff(reference, 'days');
  if (diff > -7 && diff < 7) return m.format('ddd D MMM');
  return m.format('D MMM');
}

export function getDateClassForCapture(d: string, referenceDate?: string): string {
  const reference = referenceDate === undefined ? moment() : moment(referenceDate, 'YYYY-MM-DD');
  const today = reference.format('YYYY-MM-DD');
  if (d < today) return 'is-overdue';
  if (d === today) return 'is-today';
  const tomorrow = reference.clone().add(1, 'day').format('YYYY-MM-DD');
  if (d === tomorrow) return 'is-tomorrow';
  const dayAfter = reference.clone().add(2, 'days').format('YYYY-MM-DD');
  if (d === dayAfter) return 'is-soon';
  return '';
}
