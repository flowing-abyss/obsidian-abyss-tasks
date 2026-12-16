import { Notice, type App } from 'obsidian';
import { uiFragment, uiText } from '../../languages/messages';
import { exactLinkToken } from '../../markdown/links';
import type { ProjectPropertyCatalog } from '../../projects/ObsidianProjectProperties';
import { parseProjectDate, projectCalendarDayFromParsed } from '../../projects/projectDateValue';
import { isProjectEditValidationError } from '../../projects/projectEditError';
import type { ProjectFieldCatalogItem, ProjectPropertyType } from '../../projects/projectFields';
import { projectPropertyPresetIdentity } from '../../projects/projectPropertyPresets';
import { projectTableLinkTargetParts } from '../../projects/projectTableLinkTarget';
import { projectStatusDisplayName } from '../../projects/status';
import type { ProjectStatus } from '../../settings/types';
import { normalizeTag } from '../../tags/markdownTagRename';
import { isRealmHTMLElement, isRealmNode } from '../../ui/domRealm';
import { isImeOwnedEvent } from '../../ui/ime';
import type { ProjectPropertySuggestion } from '../../ui/ProjectPropertySuggest';
import {
  projectPropertyValuePresentation,
  projectTagLabel,
} from '../../ui/projectPropertyValuePresentation';
import { mountProjectCellValuePicker } from './projectCellValuePicker';
import { projectFieldLabel } from './projectFieldLabel';

export type ProjectCellEditorResult = 'committed' | 'cancelled';
export type ProjectCellEditorNavigation =
  'restore-current' | 'tab-forward' | 'tab-backward' | 'preserve-focus';
interface ProjectCellEditorCloseContext {
  readonly navigation: ProjectCellEditorNavigation;
  readonly focusTarget?: HTMLElement;
}

export interface ProjectCellEditorOptions {
  readonly app: App;
  readonly container: HTMLElement;
  readonly field: ProjectFieldCatalogItem;
  readonly value: unknown;
  readonly catalog: ProjectPropertyCatalog;
  readonly resolveField?: (fieldId: string) => ProjectFieldCatalogItem | undefined;
  readonly statuses?: readonly ProjectStatus[];
  readonly presets?: readonly ProjectPropertySuggestion[];
  readonly sourceField?: string;
  readonly sourcePath?: string;
  /** Keep explicit value changes open in a retained property menu. Keyboard dismissal still closes. */
  readonly closeOnChange?: boolean;
  readonly save: (value: unknown) => Promise<void>;
  readonly onClose: (
    result: ProjectCellEditorResult,
    context: ProjectCellEditorCloseContext,
  ) => void;
  readonly restoreFocus?: () => void;
}

export type ProjectCellEditSession = Pick<
  ProjectCellEditorOptions,
  'field' | 'value' | 'presets' | 'save'
>;

export interface ProjectCellEditorHandle {
  readonly element: HTMLElement;
  readonly preferredWidth: number | undefined;
  commit(): Promise<boolean>;
  cancel(): void;
  focus(): void;
  closeSuggestion(): void;
  destroy(): void;
}

interface EditorControl {
  readonly focusTarget?: HTMLElement;
  readonly preferredWidth?: number;
  value(): unknown;
  discardUnsubmitted?(): void;
  destroy?(): void;
}

interface EditorEvents {
  changed(): void;
  cancel(): void;
  commit(close: boolean): void;
  invalid(message: string): void;
}

function isEditablePropertyType(
  type: ProjectFieldCatalogItem['type'],
): type is ProjectPropertyType {
  return (
    type === 'text' ||
    type === 'list' ||
    type === 'number' ||
    type === 'checkbox' ||
    type === 'date' ||
    type === 'datetime' ||
    type === 'tags'
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function copyValue(value: unknown): unknown {
  return Array.isArray(value) ? value.map(copyValue) : value;
}

function equalValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length && left.every((value, index) => equalValue(value, right[index]))
    );
  }
  return Object.is(left, right);
}

function unchangedDraft(
  changed: boolean,
  value: unknown,
  initialValue: unknown,
  committedValue: unknown,
): boolean {
  return (!changed && equalValue(value, initialValue)) || equalValue(value, committedValue);
}

function initialControlValue(control: EditorControl | undefined, source: unknown): unknown {
  if (control === undefined) return copyValue(source);
  try {
    return copyValue(control.value());
  } catch {
    return copyValue(source);
  }
}

function editorKeyboardNavigation(event: KeyboardEvent): ProjectCellEditorNavigation | undefined {
  if (event.defaultPrevented) return undefined;
  if (event.key === 'Tab') return event.shiftKey ? 'tab-backward' : 'tab-forward';
  if (event.key !== 'Enter') return undefined;
  if (
    isRealmNode(event.target, 'HTMLButtonElement') ||
    isRealmNode(event.target, 'HTMLTextAreaElement')
  ) {
    return undefined;
  }
  return 'restore-current';
}

function appendSuggestion(
  options: ProjectCellEditorOptions,
  result: ProjectPropertySuggestion[],
  seen: Set<string>,
  suggestion: ProjectPropertySuggestion,
): void {
  const identity = editorValueIdentity(options, suggestion.value);
  if (seen.has(identity)) return;
  seen.add(identity);
  result.push(
    options.field.type === 'tags' && suggestion.appearance === undefined
      ? { ...suggestion, appearance: 'tag' }
      : suggestion,
  );
}

function editorValueIdentity(options: ProjectCellEditorOptions, value: unknown): string {
  if (options.field.type === 'tags' && typeof value === 'string') {
    const tag = normalizeTag(value);
    if (tag !== null) return `tag:${tag}`;
  }
  return projectPropertyPresetIdentity(value);
}

function catalogSuggestion(
  options: ProjectCellEditorOptions,
  value: string,
): ProjectPropertySuggestion | undefined {
  const presentation = projectPropertyValuePresentation(value);
  let rawValue: string | number = value;
  if (options.field.type === 'number') {
    if (value.trim() === '') return undefined;
    const number = Number(value);
    if (!Number.isFinite(number)) return undefined;
    rawValue = number;
  }
  return {
    kind: 'value',
    value: rawValue,
    label: options.field.type === 'tags' ? projectTagLabel(presentation.label) : presentation.label,
    ...(presentation.detail === undefined ? {} : { detail: presentation.detail }),
    ...(options.field.type === 'tags' ? { appearance: 'tag' as const } : {}),
  };
}

function withCollidingLinkDetails(
  suggestions: readonly ProjectPropertySuggestion[],
): ProjectPropertySuggestion[] {
  const counts = new Map<string, number>();
  for (const suggestion of suggestions) {
    if (projectPropertyValuePresentation(String(suggestion.value)).link === undefined) continue;
    const key = suggestion.label.toLocaleLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return suggestions.map((suggestion) => {
    const link = projectPropertyValuePresentation(String(suggestion.value)).link;
    return link !== undefined && (counts.get(suggestion.label.toLocaleLowerCase()) ?? 0) > 1
      ? { ...suggestion, detail: suggestion.detail ?? link.target }
      : suggestion;
  });
}

function mergedSuggestions(options: ProjectCellEditorOptions): ProjectPropertySuggestion[] {
  const result: ProjectPropertySuggestion[] = [];
  const seen = new Set<string>();
  for (const suggestion of options.presets ?? [])
    appendSuggestion(options, result, seen, suggestion);
  const source = options.sourceField ?? options.field.property;
  const catalogValues = source === undefined ? [] : options.catalog.values(source);
  for (const value of catalogValues) {
    const suggestion = catalogSuggestion(options, value);
    if (suggestion !== undefined) appendSuggestion(options, result, seen, suggestion);
  }
  return withCollidingLinkDetails(result);
}

function textControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl {
  const input = root.createEl('input', {
    cls: 'abyss-project-editor-input',
    attr: {
      type: 'text',
      enterkeyhint: 'enter',
      'aria-label': projectFieldLabel(options.field),
      autocomplete: 'off',
    },
  });
  input.value = typeof options.value === 'string' ? options.value : '';
  input.addEventListener('input', () => {
    events.changed();
  });
  return { focusTarget: input, value: () => input.value };
}

function descriptionControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl {
  const label = root.createSpan({ cls: 'abyss-sr-only', text: projectFieldLabel(options.field) });
  label.id = 'abyss-project-description-editor-label';
  const textarea = root.createEl('textarea', {
    cls: 'abyss-project-editor-input abyss-project-description-editor',
    attr: { 'aria-labelledby': label.id, placeholder: uiText('description') },
  });
  textarea.value = typeof options.value === 'string' ? options.value : '';
  textarea.addEventListener('input', () => {
    events.changed();
  });
  return { focusTarget: textarea, value: () => textarea.value };
}

function internalLinkPath(options: ProjectCellEditorOptions, value: string): string | undefined {
  const link = exactLinkToken(value);
  if (link === undefined) return undefined;
  const parts = projectTableLinkTargetParts(link);
  if (parts.externalTarget !== undefined) return undefined;
  return options.app.metadataCache
    .getFirstLinkpathDest(parts.resolverTarget, options.sourcePath ?? '')
    ?.path.toLocaleLowerCase();
}

function equivalentListValue(
  options: ProjectCellEditorOptions,
  existing: unknown,
  candidate: unknown,
): boolean {
  if (options.field.type === 'tags') {
    return editorValueIdentity(options, existing) === editorValueIdentity(options, candidate);
  }
  if (Object.is(existing, candidate)) return true;
  if (typeof existing !== 'string' || typeof candidate !== 'string') return false;
  const existingPath = internalLinkPath(options, existing);
  return existingPath !== undefined && existingPath === internalLinkPath(options, candidate);
}

function validNativeInput(input: HTMLInputElement, label: string, kind: string): void {
  if (input.validity.badInput) throw new Error(`${label} must be a valid ${kind}.`);
}

interface TemporalControlOptions {
  readonly root: HTMLElement;
  readonly type: 'date' | 'datetime-local';
  readonly label: string;
  readonly value: unknown;
  readonly events: EditorEvents;
}

function padTemporalPart(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function localDatetimeDraft(value: string, parsed: Date): string {
  const date = [
    padTemporalPart(parsed.getFullYear(), 4),
    padTemporalPart(parsed.getMonth() + 1),
    padTemporalPart(parsed.getDate()),
  ].join('-');
  const time = [padTemporalPart(parsed.getHours()), padTemporalPart(parsed.getMinutes())].join(':');
  const seconds = /T\d{2}:\d{2}:\d{2}/u.test(value);
  if (!seconds) return `${date}T${time}`;
  const base = `${date}T${time}:${padTemporalPart(parsed.getSeconds())}`;
  const precision = /\.(\d{1,3})/u.exec(value)?.[1]?.length ?? 0;
  if (precision === 0) return base;
  return `${base}.${padTemporalPart(parsed.getMilliseconds(), 3).slice(0, precision)}`;
}

function temporalDraftValue(type: TemporalControlOptions['type'], value: unknown): string {
  if (typeof value !== 'string') return '';
  const parsed = parseProjectDate(value);
  if (parsed === undefined) return value;
  if (type === 'date') return projectCalendarDayFromParsed(parsed);
  if (parsed.kind === 'date') return `${projectCalendarDayFromParsed(parsed)}T00:00`;
  if (!/(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return value;
  return localDatetimeDraft(value, parsed.value);
}

function temporalControl(options: TemporalControlOptions): EditorControl {
  const { root, type, label, value, events } = options;
  let keyboardEditing = false;
  const input = root.createEl('input', {
    cls: 'abyss-project-editor-input',
    attr: { type, 'aria-label': label, ...(type === 'datetime-local' ? { step: 'any' } : {}) },
  });
  input.value = temporalDraftValue(type, value);
  input.addEventListener('input', () => {
    events.changed();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== 'Tab' && event.key !== 'Escape') {
      keyboardEditing = true;
    }
  });
  input.addEventListener('pointerdown', () => {
    keyboardEditing = false;
  });
  input.addEventListener('change', () => {
    events.changed();
    if (!keyboardEditing) events.commit(true);
  });
  return {
    focusTarget: input,
    value: () => {
      validNativeInput(input, label, type === 'date' ? 'date' : uiFragment('dateAndTime'));
      return input.value;
    },
  };
}

function numberControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl {
  const { label } = options.field;
  const value = options.value;
  const input = root.createEl('input', {
    cls: 'abyss-project-editor-input',
    attr: { type: 'number', 'aria-label': label },
  });
  input.value = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  input.addEventListener('input', () => {
    events.changed();
  });
  input.addEventListener('change', () => {
    events.changed();
    events.commit(true);
  });
  return {
    focusTarget: input,
    value: (): unknown => {
      validNativeInput(input, label, 'number');
      if (input.value === '') return '';
      const number = input.valueAsNumber;
      if (!Number.isFinite(number)) throw new Error(`${label} must be a finite number.`);
      return number;
    },
  };
}

function numberPickerLiteral(options: ProjectCellEditorOptions, query: string): number {
  const value = Number(query);
  if (!Number.isFinite(value)) throw new Error(`${options.field.label} must be a finite number.`);
  return value;
}

function pickerAppearance(options: ProjectCellEditorOptions): 'status' | 'tag' | undefined {
  if (options.field.type === 'tags') return 'tag';
  if (options.field.type === 'status') return 'status';
  return undefined;
}

function valuePickerControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
  suggestions: readonly ProjectPropertySuggestion[],
): EditorControl {
  const appearance = pickerAppearance(options);
  const literal =
    options.field.type === 'number'
      ? (query: string): number => numberPickerLiteral(options, query)
      : (query: string): string => query;
  const multiple = options.field.type === 'list' || options.field.type === 'tags';
  return mountProjectCellValuePicker({
    app: options.app,
    root,
    sourcePath: options.sourcePath ?? '',
    label: projectFieldLabel(options.field),
    multiple,
    value: options.value,
    suggestions,
    ...(appearance === undefined ? {} : { appearance }),
    equivalent: (left, right) => equivalentListValue(options, left, right),
    literal,
    onChange: () => {
      events.changed();
    },
    onCommit: () => {
      events.commit(!multiple);
    },
    onInvalid: (message) => {
      events.invalid(message);
    },
  });
}

function textPropertyControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl {
  if (options.field.id === 'description') return descriptionControl(options, root, events);
  const suggestions = mergedSuggestions(options);
  return suggestions.length === 0
    ? textControl(options, root, events)
    : valuePickerControl(options, root, events, suggestions);
}

function numberPropertyControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl {
  const suggestions = mergedSuggestions(options);
  return suggestions.length === 0
    ? numberControl(options, root, events)
    : valuePickerControl(options, root, events, suggestions);
}

function propertyControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  type: ProjectPropertyType,
  events: EditorEvents,
): EditorControl {
  switch (type) {
    case 'text':
      return textPropertyControl(options, root, events);
    case 'list':
    case 'tags':
      return valuePickerControl(options, root, events, mergedSuggestions(options));
    case 'number':
      return numberPropertyControl(options, root, events);
    case 'checkbox': {
      const input = root.createEl('input', {
        cls: 'abyss-project-editor-checkbox metadata-input-checkbox',
        attr: {
          type: 'checkbox',
          'aria-label': projectFieldLabel(options.field),
          'data-indeterminate': String(options.value !== true && options.value !== false),
        },
      });
      input.checked = options.value === true;
      input.indeterminate = false;
      input.addEventListener('change', () => {
        events.changed();
        events.commit(true);
      });
      return { focusTarget: input, value: () => input.checked };
    }
    case 'date':
      return temporalControl({
        root,
        type: 'date',
        label: projectFieldLabel(options.field),
        value: options.value,
        events,
      });
    case 'datetime':
      return temporalControl({
        root,
        type: 'datetime-local',
        label: projectFieldLabel(options.field),
        value: options.value,
        events,
      });
  }
}

function statusControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl {
  const current = typeof options.value === 'string' ? options.value : '';
  const configured = options.statuses ?? [];
  const catalogValues = options.catalog.values(options.sourceField ?? options.field.property ?? '');
  const unknown = catalogValues.filter(
    (value) => !configured.some(({ name }) => name === value) && value !== current,
  );
  const suggestions = [
    ...(current.length > 0 && !configured.some(({ name }) => name === current)
      ? [{ kind: 'value' as const, value: current, label: current, appearance: 'status' as const }]
      : []),
    ...configured.map((status) => ({
      kind: 'value' as const,
      value: status.name,
      label: projectStatusDisplayName(status),
      appearance: 'status' as const,
      display: status.display ?? 'badge',
      ...(status.color === undefined ? {} : { color: status.color }),
    })),
    ...unknown.map((value) => ({
      kind: 'value' as const,
      value,
      label: value,
      appearance: 'status' as const,
    })),
  ];
  return valuePickerControl(options, root, events, suggestions);
}

function buildControl(
  options: ProjectCellEditorOptions,
  root: HTMLElement,
  events: EditorEvents,
): EditorControl | undefined {
  if (isEditablePropertyType(options.field.type)) {
    return propertyControl(options, root, options.field.type, events);
  }
  if (options.field.type === 'status') return statusControl(options, root, events);
  return undefined;
}

class ProjectCellEditorLifecycle implements ProjectCellEditorHandle {
  readonly element: HTMLElement;
  private readonly control_abyssPrivate: EditorControl | undefined;
  private readonly error_abyssPrivate: HTMLElement;
  private committedValue_abyssPrivate: unknown;
  private initialDraftValue_abyssPrivate: unknown;
  private changed_abyssPrivate = false;
  private saveInFlight_abyssPrivate: Promise<boolean> | undefined;
  private savePending_abyssPrivate = false;
  private closeRequested_abyssPrivate = false;
  private closeNavigation_abyssPrivate: ProjectCellEditorNavigation = 'restore-current';
  private closeFocusTarget_abyssPrivate: HTMLElement | undefined;
  private closeResult_abyssPrivate: ProjectCellEditorResult = 'committed';
  private ownedPointerActive_abyssPrivate = false;
  private ownedPointerCleanup_abyssPrivate: (() => void) | undefined;
  private closed_abyssPrivate = false;
  private failureFocusAllowed_abyssPrivate = true;
  private ownerRevision_abyssPrivate = 0;
  private ownerDocument_abyssPrivate: Document | undefined;
  private nativeCleanup_abyssPrivate: (() => void) | undefined;
  private readonly migrationCleanup_abyssPrivate: () => void;

  constructor(private readonly options_abyssPrivate: ProjectCellEditorOptions) {
    this.committedValue_abyssPrivate = copyValue(options_abyssPrivate.value);
    this.initialDraftValue_abyssPrivate = copyValue(options_abyssPrivate.value);
    this.element = options_abyssPrivate.container.createDiv({ cls: 'abyss-project-cell-editor' });
    this.error_abyssPrivate = this.element.createDiv({
      cls: 'abyss-project-editor-error',
      attr: { role: 'alert', 'aria-live': 'polite' },
    });
    const events: EditorEvents = {
      changed: () => {
        this.changed_abyssPrivate = true;
        this.error_abyssPrivate.empty();
      },
      cancel: () => {
        this.cancel();
      },
      commit: (close) => {
        this.requestCommit_abyssPrivate(
          close && options_abyssPrivate.closeOnChange !== false,
          'restore-current',
        );
      },
      invalid: (message) => {
        this.error_abyssPrivate.setText(message);
        this.focusAfterFailure_abyssPrivate();
      },
    };
    this.control_abyssPrivate = buildControl(options_abyssPrivate, this.element, events);
    this.initialDraftValue_abyssPrivate = initialControlValue(
      this.control_abyssPrivate,
      options_abyssPrivate.value,
    );
    this.element.appendChild(this.error_abyssPrivate);
    if (this.control_abyssPrivate === undefined) this.renderUnavailable_abyssPrivate();
    this.element.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    this.element.addEventListener('keydown', this.onKeyDown_abyssPrivate);
    this.element.addEventListener('focusout', this.onFocusOut_abyssPrivate);
    this.element.addEventListener('pointerdown', this.onOwnedPointerDown_abyssPrivate, true);
    this.element.addEventListener('click', () => {
      this.clearOwnedPointer_abyssPrivate();
    });
    this.bindOwner_abyssPrivate();
    this.migrationCleanup_abyssPrivate = this.element.onWindowMigrated(this.bindOwner_abyssPrivate);
    this.element.addEventListener('focusin', this.bindOwner_abyssPrivate, true);
  }

  get preferredWidth(): number | undefined {
    return this.control_abyssPrivate?.preferredWidth;
  }

  commit(): Promise<boolean> {
    this.bindOwner_abyssPrivate();
    this.failureFocusAllowed_abyssPrivate = true;
    return this.commitWithOptions_abyssPrivate(true, 'restore-current');
  }

  cancel(): void {
    if (this.control_abyssPrivate?.discardUnsubmitted === undefined) {
      this.finish_abyssPrivate('cancelled');
      return;
    }
    this.control_abyssPrivate.discardUnsubmitted();
    this.closeResult_abyssPrivate = 'cancelled';
    this.requestCommit_abyssPrivate(true, 'restore-current');
  }

  focus(): void {
    this.control_abyssPrivate?.focusTarget?.focus({ preventScroll: true });
  }

  closeSuggestion(): void {}

  destroy(): void {
    if (this.closed_abyssPrivate) return;
    this.closed_abyssPrivate = true;
    this.migrationCleanup_abyssPrivate();
    this.nativeCleanup_abyssPrivate?.();
    this.element.removeEventListener('focusin', this.bindOwner_abyssPrivate, true);
    this.clearOwnedPointer_abyssPrivate();
    this.control_abyssPrivate?.destroy?.();
    this.element.remove();
  }

  private readonly bindOwner_abyssPrivate = (): void => {
    const doc = this.element.ownerDocument;
    if (this.closed_abyssPrivate || doc === this.ownerDocument_abyssPrivate) return;
    if (this.ownerDocument_abyssPrivate !== undefined) this.revokeFailureFocus_abyssPrivate();
    this.clearOwnedPointer_abyssPrivate();
    this.nativeCleanup_abyssPrivate?.();
    this.ownerDocument_abyssPrivate = doc;
    this.ownerRevision_abyssPrivate += 1;
    const win = doc.defaultView;
    let live = true;
    const blur = (): void => {
      if (live && this.element.ownerDocument === doc) this.revokeFailureFocus_abyssPrivate();
    };
    const pointer = (event: PointerEvent): void => {
      if (live && this.element.ownerDocument === doc)
        this.onDocumentPointerDown_abyssPrivate(event);
    };
    win?.addEventListener('blur', blur);
    doc.addEventListener('pointerdown', pointer, true);
    this.nativeCleanup_abyssPrivate = () => {
      live = false;
      win?.removeEventListener('blur', blur);
      doc.removeEventListener('pointerdown', pointer, true);
    };
  };

  private renderUnavailable_abyssPrivate(): void {
    const { field } = this.options_abyssPrivate;
    this.error_abyssPrivate.setText(
      field.type === null
        ? uiText('projectPropertyTypeIsNotConfiguredChoose')
        : uiText('valueIsNotEditableHere', { label: field.label }),
    );
  }

  private readonly onKeyDown_abyssPrivate = (event: KeyboardEvent): void => {
    this.bindOwner_abyssPrivate();
    if (isImeOwnedEvent(event)) return;
    if (this.handleEscape_abyssPrivate(event)) return;
    const navigation = editorKeyboardNavigation(event);
    if (navigation === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    this.requestCommit_abyssPrivate(true, navigation);
  };

  private handleEscape_abyssPrivate(event: KeyboardEvent): boolean {
    if (event.key !== 'Escape') return false;
    event.preventDefault();
    event.stopPropagation();
    this.cancel();
    return true;
  }

  private readonly onFocusOut_abyssPrivate = (event: FocusEvent): void => {
    this.bindOwner_abyssPrivate();
    const revision = this.ownerRevision_abyssPrivate;
    const next = event.relatedTarget;
    if (isRealmNode(next, 'Node') && this.element.contains(next)) {
      return;
    }
    if (this.ownedPointerActive_abyssPrivate) {
      return;
    }
    this.revokeFailureFocus_abyssPrivate();
    const finish = (): void => {
      if (this.closed_abyssPrivate || this.ownerRevision_abyssPrivate !== revision) return;
      const active = this.element.ownerDocument.activeElement;
      if (this.element.contains(active)) return;
      this.requestCommit_abyssPrivate(
        true,
        'preserve-focus',
        isRealmHTMLElement(next) ? next : undefined,
      );
    };
    const ownerWindow = this.element.ownerDocument.defaultView;
    if (ownerWindow === null) finish();
    else ownerWindow.queueMicrotask(finish);
  };

  private readonly onDocumentPointerDown_abyssPrivate = (event: PointerEvent): void => {
    const target = event.target;
    if (isRealmNode(target, 'Node') && this.element.contains(target)) return;
    this.requestCommit_abyssPrivate(
      true,
      'preserve-focus',
      isRealmHTMLElement(target) ? target : undefined,
    );
  };

  private readonly onOwnedPointerDown_abyssPrivate = (): void => {
    this.bindOwner_abyssPrivate();
    this.ownedPointerCleanup_abyssPrivate?.();
    this.ownedPointerActive_abyssPrivate = true;
    const ownerDocument = this.element.ownerDocument;
    const ownerWindow = ownerDocument.defaultView;
    let timeout: number | undefined;
    let live = true;
    const release = (): void => {
      if (!live || this.element.ownerDocument !== ownerDocument) return;
      if (ownerWindow === null) {
        this.clearOwnedPointer_abyssPrivate();
        return;
      }
      ownerWindow.clearTimeout(timeout);
      timeout = ownerWindow.setTimeout(() => {
        if (live && this.element.ownerDocument === ownerDocument)
          this.clearOwnedPointer_abyssPrivate();
      }, 0);
    };
    const cancel = (): void => {
      if (live && this.element.ownerDocument === ownerDocument)
        this.clearOwnedPointer_abyssPrivate();
    };
    this.ownedPointerCleanup_abyssPrivate = () => {
      live = false;
      ownerWindow?.clearTimeout(timeout);
      ownerDocument.removeEventListener('pointerup', release);
      ownerDocument.removeEventListener('pointercancel', cancel);
      this.ownedPointerCleanup_abyssPrivate = undefined;
    };
    ownerDocument.addEventListener('pointerup', release);
    ownerDocument.addEventListener('pointercancel', cancel);
  };

  private clearOwnedPointer_abyssPrivate(): void {
    this.ownedPointerActive_abyssPrivate = false;
    this.ownedPointerCleanup_abyssPrivate?.();
  }

  private validateCurrentType_abyssPrivate(): boolean {
    const { field, resolveField } = this.options_abyssPrivate;
    if (!field.id.startsWith('property:')) return true;
    if (resolveField === undefined) return true;
    const configured = resolveField(field.id);
    const matches =
      configured !== undefined &&
      configured.type !== null &&
      configured.id === field.id &&
      configured.property === field.property &&
      configured.type === field.type;
    if (matches) return true;
    this.error_abyssPrivate.setText(uiText('thisProjectPropertyConfigurationChangedCloseAnd'));
    this.focusAfterFailure_abyssPrivate();
    return false;
  }

  private commitWithOptions_abyssPrivate(
    close: boolean,
    navigation: ProjectCellEditorNavigation,
    focusTarget?: HTMLElement,
  ): Promise<boolean> {
    if (this.closed_abyssPrivate) return Promise.resolve(true);
    this.closeRequested_abyssPrivate ||= close;
    if (
      close &&
      !(
        navigation === 'preserve-focus' &&
        this.saveInFlight_abyssPrivate !== undefined &&
        (this.closeNavigation_abyssPrivate === 'tab-forward' ||
          this.closeNavigation_abyssPrivate === 'tab-backward')
      )
    ) {
      this.closeNavigation_abyssPrivate = navigation;
      this.closeFocusTarget_abyssPrivate =
        navigation === 'preserve-focus' ? focusTarget : undefined;
    }
    if (this.saveInFlight_abyssPrivate !== undefined) {
      const inFlight = this.saveInFlight_abyssPrivate;
      this.savePending_abyssPrivate = true;
      return inFlight.then(async (saved): Promise<boolean> => {
        if (!saved) {
          this.savePending_abyssPrivate = false;
          return false;
        }
        if (this.closed_abyssPrivate || !this.savePending_abyssPrivate) return saved;
        this.savePending_abyssPrivate = false;
        return await this.commitWithOptions_abyssPrivate(
          this.closeRequested_abyssPrivate,
          this.closeNavigation_abyssPrivate,
          this.closeFocusTarget_abyssPrivate,
        );
      });
    }
    const saving = this.saveUntilCurrent_abyssPrivate().catch((error: unknown) => {
      this.handleSaveFailure_abyssPrivate(error);
      return false;
    });
    this.saveInFlight_abyssPrivate = saving;
    const clearInFlight = (): void => {
      if (this.saveInFlight_abyssPrivate === saving) this.saveInFlight_abyssPrivate = undefined;
    };
    saving.then(clearInFlight, clearInFlight);
    return saving;
  }

  private requestCommit_abyssPrivate(
    close: boolean,
    navigation: ProjectCellEditorNavigation,
    focusTarget?: HTMLElement,
  ): void {
    this.bindOwner_abyssPrivate();
    this.failureFocusAllowed_abyssPrivate = navigation !== 'preserve-focus';
    this.commitWithOptions_abyssPrivate(close, navigation, focusTarget).then(
      () => undefined,
      (error: unknown) => {
        this.handleSaveFailure_abyssPrivate(error);
      },
    );
  }

  private readDraft_abyssPrivate(
    control: EditorControl,
  ): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
    try {
      return { ok: true, value: control.value() };
    } catch (error) {
      this.error_abyssPrivate.setText(errorMessage(error));
      this.focusAfterFailure_abyssPrivate();
      return { ok: false };
    }
  }

  private finishUnchanged_abyssPrivate(): void {
    if (this.closeRequested_abyssPrivate) {
      this.finish_abyssPrivate(this.closeResult_abyssPrivate, this.closeNavigation_abyssPrivate);
    } else {
      this.focus();
    }
  }

  private async persistDraft_abyssPrivate(value: unknown): Promise<boolean> {
    try {
      await this.options_abyssPrivate.save(value);
      return true;
    } catch (error) {
      this.handleSaveFailure_abyssPrivate(error);
      return false;
    }
  }

  private async saveUntilCurrent_abyssPrivate(): Promise<boolean> {
    const control = this.control_abyssPrivate;
    if (control === undefined || !this.validateCurrentType_abyssPrivate()) return false;
    this.error_abyssPrivate.empty();
    while (!this.closed_abyssPrivate) {
      const draft = this.readDraft_abyssPrivate(control);
      if (!draft.ok) return false;
      if (
        unchangedDraft(
          this.changed_abyssPrivate,
          draft.value,
          this.initialDraftValue_abyssPrivate,
          this.committedValue_abyssPrivate,
        )
      ) {
        this.finishUnchanged_abyssPrivate();
        return true;
      }
      const submitted = copyValue(draft.value);
      if (!(await this.persistDraft_abyssPrivate(submitted))) return false;
      this.committedValue_abyssPrivate = submitted;
      this.initialDraftValue_abyssPrivate = copyValue(submitted);
      this.changed_abyssPrivate = false;
    }
    return true;
  }

  private readonly revokeFailureFocus_abyssPrivate = (): void => {
    this.failureFocusAllowed_abyssPrivate = false;
  };

  private focusAfterFailure_abyssPrivate(): void {
    this.bindOwner_abyssPrivate();
    if (
      this.failureFocusAllowed_abyssPrivate &&
      !this.closed_abyssPrivate &&
      this.element.isConnected &&
      this.element.ownerDocument.hasFocus()
    )
      this.focus();
  }

  private handleSaveFailure_abyssPrivate(error: unknown): void {
    const message = errorMessage(error);
    if (isProjectEditValidationError(error)) {
      this.error_abyssPrivate.setText(message);
      this.focusAfterFailure_abyssPrivate();
      return;
    }
    this.error_abyssPrivate.setText(
      uiText('couldNotSaveValueValue', { label: this.options_abyssPrivate.field.label, message }),
    );
    console.error('[abyss-tasks] Could not save project property', {
      property: this.options_abyssPrivate.field.property,
      cause: error,
    });
    new Notice(
      uiText('couldNotSaveValueValue', { label: this.options_abyssPrivate.field.label, message }),
    );
    this.focusAfterFailure_abyssPrivate();
  }

  private finish_abyssPrivate(
    result: ProjectCellEditorResult,
    navigation: ProjectCellEditorNavigation = 'restore-current',
  ): void {
    if (this.closed_abyssPrivate) return;
    this.destroy();
    this.options_abyssPrivate.onClose(result, {
      navigation,
      ...(this.closeFocusTarget_abyssPrivate === undefined
        ? {}
        : { focusTarget: this.closeFocusTarget_abyssPrivate }),
    });
    if (navigation === 'restore-current') this.options_abyssPrivate.restoreFocus?.();
  }
}

/** Mounts one transient inline editor. The returned handle owns all editor-local cleanup. */
export function mountProjectCellEditor(options: ProjectCellEditorOptions): ProjectCellEditorHandle {
  return new ProjectCellEditorLifecycle(options);
}
