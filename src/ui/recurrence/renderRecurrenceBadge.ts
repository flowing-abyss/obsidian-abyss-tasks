import { setIcon } from 'obsidian';
import { uiText } from '../../languages/messages';
import { parseRecurrenceRule, recurrenceLabel, type RecurrenceParseResult } from '../../tasks';

export interface RecurrenceBadgeInput {
  readonly rule: string;
  readonly validity: 'valid' | 'invalid';
  readonly reason?: string;
  readonly forecast?: boolean;
}

export function recurrenceIssueText(
  code: Extract<RecurrenceParseResult, { type: 'invalid' }>['code'],
): string {
  if (code === 'must-start-with-every') return uiText('startTheRuleWithEvery');
  if (code === 'unsupported-recurrence-count') return uiText('repeatingAFixedNumberOfTimesIs');
  if (code === 'unsupported-recurrence-until') return uiText('repeatingUntilADateIsNotSupported');
  if (code === 'invalid-when-done') return uiText('putWhenDoneOnceAtTheEnd');
  if (code === 'recurrence-date-required') return uiText('addADateBeforeSettingARepeat');
  if (code === 'nested-recurrence-conflict') return uiText('removeTheNestedRepeatConflictFirst');
  if (code === 'invalid-descendant-date') return uiText('aRepeatedSubTaskHasAnInvalid');
  if (code === 'forecast-limit-reached') return uiText('theRepeatForecastLimitWasReached');
  return uiText('enterASupportedRepeatRule');
}

export function recurrenceBadgeInput(rule: string, forecast = false): RecurrenceBadgeInput {
  const parsed = parseRecurrenceRule(rule);
  if (parsed.type === 'valid') {
    return { rule, validity: 'valid', ...(forecast && { forecast: true }) };
  }
  return {
    rule,
    validity: 'invalid',
    reason: recurrenceIssueText(parsed.code),
    ...(forecast && { forecast: true }),
  };
}

export function renderRecurrenceBadge(
  container: HTMLElement,
  input: RecurrenceBadgeInput,
): HTMLElement {
  const tooltip =
    input.validity === 'invalid'
      ? uiText('invalidRepeatRuleValue', {
          value: input.reason ?? uiText('enterASupportedRepeatRule'),
        })
      : uiText('repeatsValue', { value: recurrenceLabel(input.rule) });
  const badge = container.createSpan({
    cls: 'abyss-recurrence-badge',
    attr: {
      'aria-label': tooltip,
      'data-recurrence-validity': input.validity,
      ...((input.forecast ?? false) && { 'data-recurrence-forecast': 'true' }),
    },
  });
  const icon = badge.createSpan({
    cls: 'abyss-recurrence-badge-icon',
    attr: { 'aria-hidden': 'true', 'data-icon': 'repeat-2' },
  });
  setIcon(icon, 'repeat-2');
  return badge;
}
