import type { z } from 'zod';
import type {
  ContentPlanV1,
  EffectStateV1,
  NotePlanV1,
  NoteReadPageV1,
  ProjectDtoV1,
  ProjectFieldAssignmentV1,
  ProjectSchemaV1,
  TaskCreateTreeV1,
  TaskDependenciesV1,
  TaskDependencyPreviewV1,
  TaskPatchV1,
  TasksApiV1,
  TaskTreePageV1,
  TaskTreeV1,
} from '../../api';
import { ClientFailure } from '../apiClient/failure';
import {
  commandDiagnostic,
  commandEnglish,
  commandRef,
  displayCommand,
  type CommandContent,
  type CommandRef,
} from './commandMessages';
import type { notePrepareSchema, noteReadRequestSchema, prepareSchema } from './commandSchemas';

export type CommandNoteRead = NoteReadPageV1 & {
  readonly continued?: boolean;
  readonly request?: z.infer<typeof noteReadRequestSchema>;
};

export type CommandStatusKind =
  'thinking' | 'searching' | 'ready' | 'question' | 'writing' | 'saved' | 'error';
interface CommandStatus {
  readonly ref?: CommandRef | null;
  readonly kind: CommandStatusKind;
  readonly message: string;
}
export interface CommandTaskTarget {
  readonly target: string;
  readonly revision: string;
}
export type CommandFocus =
  | {
      readonly kind: 'task';
      readonly target: string;
      readonly revision?: string;
      readonly plan?: string;
      readonly expectedPlanRevision?: string;
    }
  | { readonly kind: 'project' | 'note'; readonly target: string; readonly revision?: string };
export type CommandFocusContinuations = ReadonlyMap<
  string,
  { target: string; revision: string } | null
>;
export type CommandChange =
  | {
      readonly kind: 'dependencies';
      readonly providerEpoch: string;
      readonly preview: TaskDependencyPreviewV1;
    }
  | { readonly kind: 'task'; readonly plan: ContentPlanV1 }
  | { readonly kind: 'note'; readonly plan: NotePlanV1 }
  | {
      readonly kind: 'project-create';
      readonly id: string;
      readonly name: string;
      readonly tasks?: readonly TaskCreateTreeV1[];
      readonly schema: ProjectSchemaV1;
      readonly fields?: readonly ProjectFieldAssignmentV1[];
      readonly statusId?: string | null;
    }
  | {
      readonly kind: 'project-move';
      readonly before: TaskTreeV1;
      readonly destination: ProjectDtoV1;
    }
  | {
      readonly kind: 'project';
      readonly before: ProjectDtoV1;
      readonly fields?: readonly ProjectFieldAssignmentV1[];
      readonly statusId?: string | null;
    }
  | {
      readonly kind: 'status';
      readonly target: string;
      readonly revision: string;
      readonly symbol: string;
      readonly plan?: string;
      readonly nuance: string;
    }
  | {
      readonly kind: 'link';
      readonly plan: ContentPlanV1;
      readonly notePlan: string;
      readonly target: string;
      readonly field: 'description' | 'markdownTitle' | 'comment';
      readonly comment?: string;
      readonly template: string;
      readonly placeholder: string;
      readonly sourcePath: string;
      readonly alias: string;
    }
  | {
      readonly kind: 'cleanup';
      readonly plan: ContentPlanV1;
      readonly destinationPlan: string;
      readonly destinationRevision: string;
    };
export interface CommandProposal {
  readonly revision: number;
  readonly operations: number;
  readonly changes: readonly CommandChange[];
}
export interface CommandSaveScope {
  readonly proposalRevision: number;
  readonly changes: ReadonlyArray<
    | { readonly kind: 'change'; readonly index: number }
    | {
        readonly kind: 'task-fields';
        readonly index: number;
        readonly plan: string;
        readonly expectedPlanRevision: string;
        readonly target: string;
        readonly fields: ReadonlyArray<keyof TaskPatchV1 | 'description'>;
      }
  >;
}
export interface CommandJournalEntry {
  readonly id: string;
  readonly proposalRevision: number;
  readonly origin?: 'proposal' | 'direct';
  readonly change: CommandChange;
  readonly request: { readonly requestId: string; readonly expiresAt: number };
  readonly state: 'admitted' | 'settled';
  readonly effects?: EffectStateV1;
  readonly receipt?: unknown;
  readonly error?: string;
  readonly errorMessage?: string;
}
interface CommandExchange {
  readonly ref?: CommandRef | null;
  readonly role: 'user' | 'agent';
  readonly text: string;
}
export interface CommandStatusInput {
  readonly target: string;
  readonly revision: string;
  readonly symbol: string;
  readonly plan: string;
  readonly expectedPlanRevision: string;
}
export interface CommandSubmissionBasis {
  readonly sessionId: string;
  readonly proposalRevision: number;
}
/** Runtime-only proof from the surface that initiated this submission. */
export type CommandNoteReview = (basis: CommandSubmissionBasis) => boolean;
export type CommandPendingTransition = (
  | { readonly kind: 'focus'; readonly target: readonly CommandFocus[] }
  | { readonly kind: 'new-session' }
) & {
  readonly previousQuestion?: string | null;
  readonly previousQuestionRef?: CommandRef | null;
};
export type CommandTransitionDisposition = 'save' | 'keep' | 'discard' | 'cancel';
export interface CommandTransitionBasis extends CommandSubmissionBasis {
  readonly pendingTransition: CommandPendingTransition;
}
export type CommandPreparation =
  | { readonly kind: 'task'; readonly input: z.output<typeof prepareSchema> }
  | { readonly kind: 'note'; readonly input: z.output<typeof notePrepareSchema> };
export interface CommandRevealRequest {
  readonly id: string;
  readonly sessionId: string;
  readonly target: string;
  readonly revision: string;
}
export interface CommandSessionSnapshot {
  /** Latest graph read per task for this turn only. Never restored as edit authority. */
  readonly dependencyReads?: readonly TaskDependenciesV1[];
  readonly voiceMode?: 'manual' | 'continuous';
  readonly reveal?: CommandRevealRequest;
  readonly presentation?: { readonly proposalRevision: number; readonly changes: 'cumulative' };
  readonly uncertaintyAcknowledged?: boolean;
  readonly recovery?: 'live' | 'historical' | 'reviewing' | 'uncertain';
  readonly preparations?: readonly CommandPreparation[];
  readonly recoveryEvidence?: {
    /** The visible proposal at discard, retained for display only. */
    readonly discarded?: true;
    readonly proposal: CommandProposal;
    readonly focus: readonly CommandFocus[];
    readonly preparations: readonly CommandPreparation[];
  };
  readonly pendingTransition?: CommandPendingTransition | null;
  readonly submissionBasis?: CommandSubmissionBasis;
  readonly id: string;
  readonly input: string;
  readonly focus: readonly CommandFocus[];
  readonly context: string;
  readonly trees: ReadonlyArray<{
    readonly before: TaskTreeV1 | null;
    readonly after: TaskTreeV1 | null;
  }>;
  readonly entities: {
    readonly tasks: readonly TaskTreePageV1[];
    readonly projects: readonly ProjectDtoV1[];
    readonly notes: readonly CommandNoteRead[];
  };
  readonly exchanges: readonly CommandExchange[];
  readonly activeQuestion: string | null;
  readonly activeQuestionRef?: CommandRef | null;
  readonly status: CommandStatus;
  readonly proposal: CommandProposal;
  readonly journal: readonly CommandJournalEntry[];
  readonly actual: readonly TaskTreeV1[];
  readonly blocked: boolean;
}
export type CommandTurnOutcome = 'terminal-save' | void;
export interface CommandAgentPort {
  run(input: {
    text: string;
    signal: AbortSignal;
    session: CommandSessionSnapshot;
  }): Promise<CommandTurnOutcome>;
}
/** Required awaited durability boundary. Task9 supplies device/vault persistence; never default to a no-op. */
export interface CommandJournalPort {
  save(snapshot: CommandSessionSnapshot): Promise<void>;
}
export interface CommandSessionTransitions {
  retainArchivedInput(snapshot: CommandSessionSnapshot): Promise<void>;
  start(
    previous: CommandSessionSnapshot,
    next: CommandSessionSnapshot,
    current: () => boolean,
  ): Promise<void>;
}
export interface CommandSessionOptions {
  readonly defaultVoiceMode?: () => 'manual' | 'continuous';
  readonly api: TasksApiV1;
  readonly agent: CommandAgentPort;
  readonly journal: CommandJournalPort;
  readonly now: () => number;
  readonly id: () => string;
  readonly context?: string;
  readonly transitions?: CommandSessionTransitions;
  readonly onDispose?: () => void;
}
export interface CommandResearchResult {
  readonly outcome?: 'empty';
  readonly query: string;
  readonly summary: string;
  readonly page?: {
    readonly kind: 'page-content';
    readonly requestedUrl: string;
    readonly finalUrl: null;
    readonly limitations: readonly [
      'provider-extracted',
      'redirect-chain-unverified',
      'final-url-unverified',
      'freshness-unverified',
    ];
  };
  readonly sources: ReadonlyArray<{
    readonly url: string;
    readonly title: string | null;
    readonly snippet: string | null;
    readonly content: string | null;
    readonly evidence: 'citation' | 'retrieved-url' | 'provider-excerpt';
  }>;
  readonly truncated: boolean;
}
export interface CommandResearchPort {
  search(query: string, signal: AbortSignal): Promise<CommandResearchResult>;
  readPage?(url: string, signal: AbortSignal): Promise<CommandResearchResult>;
}
export class CommandFailure extends Error {
  constructor(
    readonly code: string,
    readonly content: CommandContent,
  ) {
    super(commandEnglish(content));
    this.name = 'CommandFailure';
  }
  get displayMessage(): string {
    return displayCommand(
      this.message,
      typeof this.content === 'string' ? undefined : this.content,
    );
  }
}
export function required<T>(value: T | undefined): T {
  if (value === undefined)
    throw new CommandFailure('UNSUPPORTED', commandRef('operationUnavailable'));
  return value;
}

export function rethrowClientFailure(error: unknown): never {
  if (error instanceof ClientFailure)
    throw new CommandFailure(error.code, commandDiagnostic(error));
  throw error;
}
