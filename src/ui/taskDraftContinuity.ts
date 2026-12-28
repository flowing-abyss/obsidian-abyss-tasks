import { uiFragment, uiText } from '../languages/messages';
import type {
  SubtaskRef,
  SubtaskSnapshot,
  TaskCommentSnapshot,
  TaskNodeRef,
  TaskSnapshot,
  TaskTextTarget,
  TimeEntryRef,
} from '../tasks';
import type { OwnedTaskSelectionProof } from './ownedTaskSelection';
import {
  buildRecurrenceRule,
  type MonthlyChoice,
  type Preset,
  type Unit,
  type Weekday,
  type YearlyChoice,
} from './recurrence/recurrenceEditorModel';
import { taskNodeRef, type TaskSelectionNode } from './taskSelection';

interface TextDraftBase {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly hadFocus: boolean;
  readonly dirty: boolean;
}

/**
 * A repeat editor's draft. Its focus fields are `focusedControl`, `selectionStart`, and
 * `selectionEnd`; a new focus field must also be removed in `unfocusedDraft`.
 */
export interface RecurrenceEditorDraft {
  readonly mode: 'structured' | 'custom';
  readonly preset?: Preset;
  readonly intervalText: string;
  readonly unit: Unit;
  readonly weekdays: readonly Weekday[];
  readonly monthly: MonthlyChoice;
  readonly yearly: YearlyChoice;
  readonly whenDone: boolean;
  readonly onCompletion: TaskSnapshot['onCompletion'];
  readonly customDraft: string;
  readonly focusedControl?: string;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly dirty: boolean;
}

export type RightPanelDraftState =
  // Session text can be copied from the recovery tray, never replayed on another line.
  | (TextDraftBase & { readonly kind: 'session-note'; readonly entry: TimeEntryRef })
  | (TextDraftBase & {
      readonly kind: 'title';
      readonly target: Extract<TaskTextTarget, { readonly type: 'title' }>;
    })
  | (TextDraftBase & {
      readonly kind: 'description';
      readonly target: Extract<TaskTextTarget, { readonly type: 'description' }>;
    })
  | (TextDraftBase & {
      readonly kind: 'existing-comment';
      readonly target: Extract<TaskTextTarget, { readonly type: 'comment' }>;
    })
  | (TextDraftBase & {
      readonly kind: 'new-comment' | 'new-subtask';
      readonly parent: TaskNodeRef;
    })
  | {
      readonly kind: 'recurrence-editor';
      readonly target: TaskNodeRef;
      readonly editor: RecurrenceEditorDraft;
      readonly hadFocus: boolean;
    };

type RestorableDraft = Exclude<RightPanelDraftState, { readonly kind: 'session-note' }>;

export interface RightPanelDraftBundle {
  readonly entries: readonly RightPanelDraftState[];
  readonly origin?: {
    readonly taskTitle: string;
    readonly filePath: string;
    readonly line: number;
  };
}

/** The new sub-task and new comment inputs, whose no-op insertion leaves the typed text. */
export function isEntryDraft(
  draft: RightPanelDraftState,
): draft is Extract<RightPanelDraftState, { readonly kind: 'new-subtask' | 'new-comment' }> {
  return draft.kind === 'new-subtask' || draft.kind === 'new-comment';
}

/** A repeat editor's state without the control and text selection it had focused. */
function unfocusedRecurrenceEditor({
  focusedControl: _focusedControl,
  selectionStart: _selectionStart,
  selectionEnd: _selectionEnd,
  ...editor
}: RecurrenceEditorDraft): RecurrenceEditorDraft {
  return editor;
}

/** The draft without its focus: `hadFocus` off, and no focused repeat control or selection. */
export function unfocusedDraft(draft: RightPanelDraftState): RightPanelDraftState {
  if (draft.kind === 'recurrence-editor') {
    return { ...draft, editor: unfocusedRecurrenceEditor(draft.editor), hadFocus: false };
  }
  return { ...draft, hadFocus: false };
}

type TaskNode = TaskSnapshot | SubtaskSnapshot;

interface UniqueEntry<T> {
  candidate: T;
  count: number;
}

export interface RightPanelDraftRebaseContext {
  readonly owned?: OwnedTaskSelectionProof;
  readonly children: WeakMap<TaskNode, ReadonlyMap<string, UniqueEntry<SubtaskSnapshot>>>;
  readonly comments: WeakMap<TaskNode, ReadonlyMap<string, UniqueEntry<TaskCommentSnapshot>>>;
  readonly paths: WeakMap<SubtaskRef, readonly SubtaskRef[]>;
}

export function createRightPanelDraftRebaseContext(
  owned?: OwnedTaskSelectionProof,
): RightPanelDraftRebaseContext {
  return {
    ...(owned === undefined ? {} : { owned }),
    children: new WeakMap(),
    comments: new WeakMap(),
    paths: new WeakMap(),
  };
}

function uniqueIndex<T>(
  values: readonly T[],
  source: (value: T) => string,
): ReadonlyMap<string, UniqueEntry<T>> {
  const index = new Map<string, UniqueEntry<T>>();
  for (const value of values) {
    const key = source(value);
    const entry = index.get(key);
    if (entry != null) entry.count += 1;
    else index.set(key, { candidate: value, count: 1 });
  }
  return index;
}

function childPath(
  target: TaskNodeRef,
  context: RightPanelDraftRebaseContext,
): readonly SubtaskRef[] {
  if (target.type === 'task') return [];
  const cached = context.paths.get(target.ref);
  if (cached != null) return cached;
  const path: SubtaskRef[] = [];
  let current: TaskNodeRef = target;
  while (current.type === 'subtask') {
    path.push(current.ref);
    current = current.ref.parent;
  }
  path.reverse();
  context.paths.set(target.ref, path);
  return path;
}

function rebaseNode(
  root: TaskSnapshot,
  stale: TaskNodeRef,
  context: RightPanelDraftRebaseContext,
): { readonly ref: TaskNodeRef; readonly node: TaskNode } | undefined {
  const owned = context.owned?.nodeSuccessor(stale);
  if (owned !== undefined) return { ref: taskNodeRef(owned), node: owned };
  if (stale.type === 'task') return { ref: { type: 'task', ref: root.ref }, node: root };
  return rebaseChildNode(root, stale, context);
}

function rebaseChildNode(
  root: TaskSnapshot,
  stale: TaskNodeRef,
  context: RightPanelDraftRebaseContext,
): { readonly ref: TaskNodeRef; readonly node: TaskNode } | undefined {
  let node: TaskNode = root;
  let ref: TaskNodeRef = { type: 'task', ref: root.ref };
  for (const staleChild of childPath(stale, context)) {
    // Owned continuation already carries this snapshot's exact ref; no source guess is needed.
    const exact: SubtaskSnapshot | undefined = node.subtasks.find(
      (child) => child.ref === staleChild,
    );
    if (exact !== undefined) {
      node = exact;
      ref = { type: 'subtask', ref: exact.ref };
      continue;
    }
    let index = context.children.get(node);
    if (index == null) {
      index = uniqueIndex(node.subtasks, (candidate) => candidate.ref.originalBlock);
      context.children.set(node, index);
    }
    const match: UniqueEntry<SubtaskSnapshot> | undefined = index.get(staleChild.originalBlock);
    const child: SubtaskSnapshot | undefined = match?.count === 1 ? match.candidate : undefined;
    if (child == null) return undefined;
    node = child;
    ref = { type: 'subtask', ref: child.ref };
  }
  return { ref, node };
}

function rebaseComment(
  root: TaskSnapshot,
  draft: Extract<RightPanelDraftState, { readonly kind: 'existing-comment' }>,
  context: RightPanelDraftRebaseContext,
): Extract<TaskTextTarget, { readonly type: 'comment' }> | undefined {
  const owned = context.owned?.commentSuccessor({ ref: draft.target.ref, text: draft.value });
  if (owned !== undefined) return { type: 'comment', ref: owned.ref };
  const parent = rebaseNode(root, draft.target.ref.parent, context);
  if (parent == null) return undefined;
  let index = context.comments.get(parent.node);
  if (index == null) {
    index = uniqueIndex(parent.node.comments, (candidate) => candidate.ref.originalMarkdown);
    context.comments.set(parent.node, index);
  }
  const match = index.get(draft.target.ref.originalMarkdown);
  const comment: TaskCommentSnapshot | undefined = match?.count === 1 ? match.candidate : undefined;
  return comment != null ? { type: 'comment', ref: comment.ref } : undefined;
}

function rebaseTitleDraft(
  draft: Extract<RightPanelDraftState, { readonly kind: 'title' }>,
  currentRoot: TaskSnapshot,
  context: RightPanelDraftRebaseContext,
): RestorableDraft | undefined {
  const target = rebaseNode(currentRoot, draft.target.target, context)?.ref;
  return target == null ? undefined : { ...draft, target: { type: 'title', target } };
}

function rebaseDescriptionDraft(
  draft: Extract<RightPanelDraftState, { readonly kind: 'description' }>,
  currentRoot: TaskSnapshot,
  context: RightPanelDraftRebaseContext,
): RestorableDraft | undefined {
  const target = rebaseNode(currentRoot, draft.target.target, context)?.ref;
  return target == null ? undefined : { ...draft, target: { type: 'description', target } };
}

type NodeDraftState = Exclude<
  RightPanelDraftState,
  { readonly kind: 'existing-comment' | 'session-note' }
>;

function rebaseNodeDraft(
  draft: NodeDraftState,
  currentRoot: TaskSnapshot,
  context: RightPanelDraftRebaseContext,
): RestorableDraft | undefined {
  switch (draft.kind) {
    case 'title':
      return rebaseTitleDraft(draft, currentRoot, context);
    case 'description':
      return rebaseDescriptionDraft(draft, currentRoot, context);
    case 'recurrence-editor': {
      const target = rebaseNode(currentRoot, draft.target, context)?.ref;
      return target == null ? undefined : { ...draft, target };
    }
    case 'new-comment':
    case 'new-subtask': {
      const parent = rebaseNode(currentRoot, draft.parent, context)?.ref;
      return parent == null ? undefined : { ...draft, parent };
    }
  }
}

export function rebaseRightPanelDraft(
  draft: RightPanelDraftState,
  currentRoot: TaskSnapshot,
  context: RightPanelDraftRebaseContext = createRightPanelDraftRebaseContext(),
): RestorableDraft | undefined {
  if (draft.kind === 'session-note') return undefined;
  if (draft.kind === 'existing-comment') {
    const target = rebaseComment(currentRoot, draft, context);
    return target == null ? undefined : { ...draft, target };
  }
  return rebaseNodeDraft(draft, currentRoot, context);
}

function structuredRecurrenceText(editor: RecurrenceEditorDraft): string {
  if (editor.preset === 'weekdays') {
    return `every weekday${editor.whenDone ? ' when done' : ''}`;
  }
  const parsed = buildRecurrenceRule({
    interval: Number(editor.intervalText),
    unit: editor.unit,
    weekdays: editor.weekdays,
    monthly: editor.monthly,
    yearly: editor.yearly,
    whenDone: editor.whenDone,
  });
  return parsed.type === 'valid' ? parsed.raw : uiFragment('invalidStructuredRecurrence');
}

function recurrenceDraftPlainText(editor: RecurrenceEditorDraft): string {
  if (editor.mode === 'custom') return editor.customDraft;
  const details = [
    `preset: ${editor.preset ?? 'customized'}`,
    `interval: ${editor.intervalText}`,
    `unit: ${editor.unit}`,
    `weekdays: ${editor.weekdays.join(', ')}`,
    `monthly: ${JSON.stringify(editor.monthly)}`,
    `yearly: ${JSON.stringify(editor.yearly)}`,
    uiText('whenDoneValue', { value: editor.whenDone ? 'yes' : 'no' }),
    uiText('onCompletionValue', { onCompletion: editor.onCompletion }),
  ];
  return [structuredRecurrenceText(editor), ...details].join('\n');
}

export function draftPlainText(draft: RightPanelDraftState): string {
  return draft.kind === 'recurrence-editor' ? recurrenceDraftPlainText(draft.editor) : draft.value;
}

export function isDirtyDraft(draft: RightPanelDraftState | undefined): boolean {
  if (draft == null) return false;
  return draft.kind === 'recurrence-editor' ? draft.editor.dirty : draft.dirty;
}

export function isDirtyDraftBundle(bundle: RightPanelDraftBundle | undefined): boolean {
  return bundle?.entries.some(isDirtyDraft) ?? false;
}

function nodeRefKey(target: TaskNodeRef): unknown {
  const path: Array<readonly [number, string]> = [];
  let current = target;
  while (current.type === 'subtask') {
    path.push([current.ref.relativeLine, current.ref.originalBlock]);
    current = current.ref.parent;
  }
  path.reverse();
  return [current.ref, path];
}

export function draftIdentity(draft: RightPanelDraftState): string {
  if (draft.kind === 'session-note') return JSON.stringify([draft.kind, draft.entry]);
  if (draft.kind === 'title' || draft.kind === 'description') {
    return JSON.stringify([draft.kind, nodeRefKey(draft.target.target)]);
  }
  if (draft.kind === 'existing-comment') {
    return JSON.stringify([
      draft.kind,
      nodeRefKey(draft.target.ref.parent),
      draft.target.ref.relativeLine,
      draft.target.ref.originalMarkdown,
    ]);
  }
  if (draft.kind === 'new-comment' || draft.kind === 'new-subtask') {
    return JSON.stringify([draft.kind, nodeRefKey(draft.parent)]);
  }
  return JSON.stringify([draft.kind, nodeRefKey('target' in draft ? draft.target : draft.parent)]);
}

export interface InspectorDraftHandoff {
  readonly live: RightPanelDraftBundle | undefined;
  readonly detached: readonly RightPanelDraftBundle[];
}

export type TaskListDraftHandoff = (
  drafts: InspectorDraftHandoff,
  root: TaskSnapshot,
  selection: readonly TaskSelectionNode[],
) => boolean;
