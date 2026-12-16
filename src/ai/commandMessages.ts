import { commandFallback, t, type CommandKey } from '../languages/messages';
import type { CommandSessionSnapshot, CommandStatusKind } from './commandTypes';

/** Only messages created by the plugin have a reference. User and model text stays literal. */
export type CommandContent = string | CommandRef;
export interface CommandRef {
  readonly key: CommandKey;
  readonly values?: Readonly<Record<string, CommandContent>>;
  readonly followUp?: readonly CommandRef[];
}

export function commandRef(key: CommandKey, values?: CommandRef['values']): CommandRef {
  return values === undefined ? { key } : { key, values };
}

function resolve(content: CommandContent, localize: boolean): string {
  if (typeof content === 'string') return content;
  const { key, values, followUp } = content;
  const args =
    values === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(values).map(([name, value]) => {
            const text = resolve(value, localize);
            return [
              name,
              name === 'entity' && typeof value !== 'string' ? text.toLowerCase() : text,
            ];
          }),
        );
  const message = localize ? t(`command.${key}`, args) : commandFallback(key, args);
  if (followUp === undefined) return message;
  return [message, ...followUp.map((item) => resolve(item, localize))].join(' ');
}

/** Canonical text for model context and older history readers. */
export function commandEnglish(content: CommandContent): string {
  return resolve(content, false);
}

export function displayCommand(text: string, ref?: CommandRef | null): string {
  return ref == null ? text : resolve(ref, true);
}

export function commandStatus(
  kind: CommandStatusKind,
  content: CommandContent,
): CommandSessionSnapshot['status'] {
  return {
    kind,
    message: commandEnglish(content).slice(0, 500),
    ...(typeof content === 'string' ? {} : { ref: content }),
  };
}

// Project errors have distinct v1 codes. Generic codes such as REVISION_CONFLICT
// need the exact API diagnostic to avoid mislabelling unrelated failures.
const projectDiagnostics = new Map<string, CommandKey>([
  ['PROJECT_MEMBERSHIP_MISMATCH', 'projectMembershipMismatch'],
  ['PROJECT_DESTINATION_EXCLUDED', 'projectDestinationExcluded'],
  ['PROJECT_TEMPLATE_MISSING', 'projectTemplateMissing'],
  ['PROJECT_TEMPLATE_UNAVAILABLE', 'projectTemplateUnavailable'],
  ['PROJECT_TEMPLATE_FAILED', 'projectTemplateFailed'],
]);
const sharedDiagnostics: readonly CommandKey[] = [
  'dependenciesChanged',
  'taskContentInvalid',
  'taskContentUnconfirmed',
  'vaultUpdating',
  'requestStopped',
  'operationUnavailable',
  'changedProjectSettings',
  'projectSettingsUnavailable',
  'selectStatus',
];

export function commandDiagnostic(error: {
  readonly code: string;
  readonly message: string;
}): CommandContent {
  const key =
    projectDiagnostics.get(error.code) ??
    sharedDiagnostics.find((candidate) => commandFallback(candidate) === error.message);
  return key === undefined ? error.message : commandRef(key);
}
