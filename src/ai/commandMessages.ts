import type catalog from '../../i18n/en.json';
import { commandText } from '../languages/messages';

export const partialWriteReviewMessage =
  'The request may be partly saved. Review the actual result before continuing.';
export const changedProjectSettingsMessage =
  'Project settings changed. Review the retained requested values before saving.';
export const unavailableWrittenTaskMessage =
  'The write settled, but a selected task is unavailable. Review the current result.';
export const unverifiedWrittenLinkMessage =
  'The note was saved; the task link could not be verified. Review the current result.';
export const unidentifiedWrittenTasksMessage =
  'The write finished, but its resulting tasks could not be identified. Review the note.';
export const pendingProjectConflictMessage =
  'The project changed while its earlier edits were pending. Review them before continuing.';
export const projectMoveFocusMessage =
  'Select the saved root task before moving it. The previous focus and proposal are retained.';
/** Fixed CommandMode chrome only. main supplies the host language; Node consumers default to English. */
export const writeJournalFailureMessage =
  'Could not save or record the result. Review the retained write journal before continuing.';
export const draftDispositionMessage =
  'Save these changes, keep them for later, discard them, or stay here?';
export const noteMoveConflictMessage =
  'Save or discard the pending changes to these notes before moving tasks. All current work is retained.';
export const completeWriteReadbackMessage =
  'The write settled, but the complete saved result could not be verified. Review the current source before continuing.';
export const changedNoteSectionReadbackMessage =
  'The note was written, but its changed section could not be verified. Read the current note before continuing.';
export const relatedContentReviewMessage =
  'Related content changed after the earlier write. Review the remaining proposal before saving.';
export const mergeAssessmentReviewMessage =
  'The earlier write invalidated the merge assessment. The source is retained for a fresh review.';
export const savedContentStatusMessage =
  'After saving the content, the status change applies completion, recurrence, deletion and dependency rules. Running timers stay on retained occurrences.';
export const changedProposalMessage =
  'The proposal changed while this input was recorded. Review the current version before confirming.';
export const microphoneUnavailableMessage = 'Microphone unavailable. Try the microphone again.';
export const recordingFailedMessage = 'Recording failed. Try the microphone again.';

export type CommandMessage = keyof typeof catalog.command;
/** Older history files stored translated status text without a disposition. */
export function matchesStoredCommandMessage(text: string, message: CommandMessage): boolean {
  return (
    text === message ||
    (message === 'Draft discarded.' && text === 'Черновик удалён.') ||
    (message === 'Saved.' && text === 'Сохранено.')
  );
}

export function commandMessage(
  message: CommandMessage,
  values?: Readonly<Record<string, string>>,
): string {
  return commandText(message, values);
}

/** Used only for application diagnostics, never user or model messages. */
export function commandDiagnostic(message: string): string {
  return commandText(message);
}
