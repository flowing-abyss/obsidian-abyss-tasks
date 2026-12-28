import { uiText } from '../languages/messages';
import type { TaskCreateContextPreview, TaskDependencyProjection, TaskSnapshot } from '../tasks';

export interface InspectorCreation {
  readonly filePath: string;
  readonly metadata: Extract<TaskCreateContextPreview, { type: 'ready' }>['metadata'];
  readonly dependencies: TaskDependencyProjection;
}
export interface CreationEditor {
  readonly input: HTMLTextAreaElement;
  remove(): void;
  readonly onCreated: () => void;
  readonly onSubmit: (submit: () => void) => void;
  readonly cancel?: () => void;
}

// Only the inspector renderer sees this value. There is no address in the task
// index before capture, so it must never become a selection or command target.
export function creationPresentation(
  { filePath, metadata }: InspectorCreation,
  statusSymbol: string,
): TaskSnapshot {
  return {
    ...metadata,
    title: '',
    markdownTitle: '',
    status: 'open',
    statusSymbol,
    ref: { filePath, line: -1, revision: '' },
    dependsOn: [],
    subtasks: [],
    comments: [],
    timeEntries: [],
    onCompletion: 'keep',
    onCompletionExplicit: false,
    source: { filePath, line: -1, originalBlock: '', originalMarkdown: '' },
    presentation: { linkCount: 0 },
  };
}

// Keep writes out of the preview. Only resume a field edit after the real
// inspector has selected the task created by this exact submission.
const addTargets = [
  ['comments', '.abyss-comment-input'],
  ['subtasks', '.abyss-subtask-section .abyss-subtask-add-row'],
  ['blocked-by', '.abyss-dep-section[data-dependency-direction="blocked-by"] .abyss-dep-add'],
  ['blocks', '.abyss-dep-section[data-dependency-direction="blocks"] .abyss-dep-add'],
] as const;
interface CreationActions {
  planning: (target: Element) => (() => void) | undefined;
  reveal: (editor: HTMLElement) => void;
  add: (tab: (typeof addTargets)[number][0]) => void;
}
function sectionAction(
  root: HTMLElement,
  target: Element,
  actions: CreationActions,
): (() => void) | undefined {
  const match = addTargets.find(([, selector]) => target.closest(selector) !== null);
  if (match !== undefined)
    return () => {
      actions.add(match[0]);
    };
  if (target.closest('.abyss-right-desc-view') === null) return;
  return () => {
    const element = root.querySelector<HTMLElement>('.abyss-right-desc-view');
    if (element === null) return;
    actions.reveal(element);
    element.click();
  };
}

export function ownCreationTitle(
  root: HTMLElement,
  field: HTMLTextAreaElement,
  actions: CreationActions,
  signal: AbortSignal,
): Pick<CreationEditor, 'onCreated' | 'onSubmit'> {
  root.scrollTop = 0;
  field.setAttribute('aria-label', uiText('taskTitle'));
  const owner = root.ownerDocument.defaultView;
  if (owner === null) throw new Error('Inspector has no window');
  let action: (() => void) | undefined;
  let submit: (() => void) | undefined;
  const guard = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof owner.Element) || target === field) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click' || field.disabled) return;
    if (field.value.trim() === '') {
      field.focus({ preventScroll: true });
      return;
    }
    action = actions.planning(target) ?? sectionAction(root, target, actions);
    submit?.();
  };
  for (const name of [
    'pointerdown',
    'mousedown',
    'click',
    'contextmenu',
    'dragstart',
    'dragover',
    'drop',
  ])
    root.addEventListener(name, guard, { capture: true, signal });
  field.addEventListener(
    'input',
    () => {
      action = undefined;
    },
    { signal },
  );
  return {
    onSubmit: (callback) => {
      submit = callback;
    },
    onCreated: () => {
      action?.();
    },
  };
}
