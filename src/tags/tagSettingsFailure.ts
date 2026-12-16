import { uiText } from '../languages/messages';
/**
 * The Notice for a failed tag settings save. `description` is a verb phrase ("archive tag"): rolled
 * back, the action failed; kept, an earlier request's save failed while a newer save kept its change.
 */
export function tagSettingsFailureNotice(description: string, rolledBack: boolean): string {
  const key = rolledBack ? 'couldNotValueYourChangesWereRolled' : 'anEarlierRequestToValueWasNot';
  return uiText(key, { description });
}
