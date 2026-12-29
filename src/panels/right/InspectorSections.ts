import { Component, Platform, setIcon, type App } from 'obsidian';
import type { AppState } from '../../app/AppState';
import { uiText } from '../../languages/messages';
import type { LinkToken } from '../../markdown/links';
import {
  formatCommentTimeLabel,
  normalizeCommentText,
  type CommentRef,
  type CommentTimeContext,
  type SubtaskSnapshot,
  type TaskCommentSnapshot,
  type TaskNodeRef,
  type TaskTextTarget,
} from '../../tasks';
import {
  enableAttachmentDrop,
  enableAttachmentPaste,
  insertAtCaret,
  whenPasteSettled,
} from '../../ui/attachmentDrop';
import { commentPreview } from '../../ui/commentPreview';
import { createControlName } from '../../ui/guardedDomWrites';
import { isImeOwnedEvent } from '../../ui/ime';
import { inspectorTitleEditor } from '../../ui/inspectorTaskElements';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import { LinkEditModal } from '../../ui/LinkEditModal';
import type { OwnedTaskSelectionProof } from '../../ui/ownedTaskSelection';
import { renderTaskText } from '../../ui/renderTaskText';
import { runAsyncAction } from '../../ui/runAsyncAction';
import { startTaskNodeDrag } from '../../ui/taskNodeDrag';
import {
  renderSubtaskTitleText,
  renderTaskCommentText,
  renderTaskDescriptionText,
} from '../../ui/taskNodeText';
import { rootTaskRef, taskNodeRef } from '../../ui/taskSelection';
import { WikiLinkSuggest } from '../../ui/WikiLinkSuggest';
import { inspectorScrollContainers } from './inspectorFieldVisibility';
import { renderRowRemove } from './inspectorRowRemove';
import type { InspectorTaskOwner, TaskLike } from './inspectorTypes';

interface InspectorSectionsOptions {
  readonly app: App;
  readonly state: AppState;
  readonly interactionOwnership: InteractionOwnershipPort;
  readonly host: {
    readonly root: () => HTMLElement;
    readonly component: () => Component;
    readonly taskOwner: (task: TaskLike) => InspectorTaskOwner;
    readonly openTaskContextMenu: (
      event: MouseEvent,
      task: TaskLike,
      row: HTMLElement,
    ) => () => void;
    readonly renderTaskStatusMarker: (parent: HTMLElement, task: TaskLike) => void;
    readonly bindHierarchyDrop: (surface: HTMLElement, task: TaskLike) => void;
    readonly finishTaskDrag: () => void;
    readonly setTaskDragCleanup: (cleanup: () => void) => void;
    readonly dismissEntrySubmission: (
      kind: 'new-subtask' | 'new-comment',
      target: TaskNodeRef,
      reason: 'outside' | 'cancelled',
    ) => void;
    readonly cancelRestoredDraftFocus: (document: Document) => void;
  };
  readonly commands: {
    readonly saveTaskTitle: (task: TaskLike, newText: string) => Promise<boolean>;
    readonly appendToTitle: (task: TaskLike, text: string) => Promise<void>;
    readonly updateDescription: (task: TaskLike, newDesc: string) => Promise<boolean>;
    readonly addSubTask: (
      task: TaskLike,
      text: string,
      input: HTMLInputElement,
    ) => Promise<boolean>;
    readonly addComment: (
      task: TaskLike,
      text: string,
      commentList: HTMLElement,
      inputEl: HTMLTextAreaElement,
    ) => Promise<boolean>;
    readonly updateComment: (
      task: TaskLike,
      comment: TaskCommentSnapshot,
      newText: string,
    ) => Promise<boolean>;
    readonly deleteComment: (task: TaskLike, comment: TaskCommentSnapshot) => Promise<boolean>;
    readonly deleteTask: (task: TaskLike) => Promise<void>;
    readonly reorderSubTask: (
      parentTask: TaskLike,
      moved: SubtaskSnapshot,
      target: SubtaskSnapshot,
      position: 'before' | 'after',
    ) => Promise<void>;
    readonly executeLinkEdit: (
      target: TaskTextTarget,
      occurrence: number,
      replacement: string,
    ) => Promise<void>;
  };
}

interface InspectorCommentRow {
  row: HTMLElement;
  comment: TaskCommentSnapshot;
  component: Component;
  textComponent: Component | undefined;
  update: () => void;
  expanded: boolean;
  disclosure: HTMLButtonElement | undefined;
}

function revealEntry(input: HTMLElement): void {
  if (input.ownerDocument.activeElement !== input) return;
  const list = input.closest<HTMLElement>('.abyss-subtask-list, .abyss-comment-list');
  if (list !== null) list.scrollTop = list.firstElementChild === input ? 0 : list.scrollHeight;
}

function renderedHeight(element: HTMLElement | null): number {
  if (element === null) return 0;
  const height = element.getBoundingClientRect().height;
  return height > 0 ? height : element.offsetHeight;
}

function replaceCommentText(row: HTMLElement, value: string): HTMLTextAreaElement {
  const text = row.querySelector<HTMLElement>('.abyss-comment-text');
  const height = renderedHeight(text);
  const textarea = row.createEl('textarea', { cls: 'abyss-comment-edit-input' });
  textarea.value = value;
  text?.replaceWith(textarea);
  if (height > 0) textarea.setCssStyles({ height: `${height}px` });
  row.addClass('is-editing');
  return textarea;
}

export function growCommentEditor(textarea: HTMLElement): void {
  const required = textarea.scrollHeight;
  if (required > textarea.clientHeight)
    textarea.setCssStyles({
      height: `${required + Math.max(0, textarea.offsetHeight - textarea.clientHeight)}px`,
    });
}

function fitCommentEditor(textarea: HTMLTextAreaElement, owner: Component): void {
  // The preview may show only the first line. Fit the full source before selecting it.
  const grow = (): void => {
    growCommentEditor(textarea);
  };
  grow();
  owner.registerDomEvent(textarea, 'input', grow);
  const win = textarea.ownerDocument.defaultView;
  if (win === null || typeof win.ResizeObserver !== 'function') return;
  let frame: number | undefined;
  let width = textarea.clientWidth;
  const observer = new win.ResizeObserver(() => {
    if (textarea.clientWidth === width) return;
    width = textarea.clientWidth;
    if (frame !== undefined) return;
    frame = win.requestAnimationFrame(() => {
      frame = undefined;
      grow();
    });
  });
  observer.observe(textarea);
  owner.register(() => {
    observer.disconnect();
    if (frame !== undefined) win.cancelAnimationFrame(frame);
  });
}

class AsyncEditLifecycle {
  #phase: 'idle' | 'saving' | 'closed' = 'idle';

  begin(): boolean {
    if (this.#phase !== 'idle') return false;
    this.#phase = 'saving';
    return true;
  }

  retry(): void {
    if (this.#phase === 'saving') this.#phase = 'idle';
  }

  close(): void {
    this.#phase = 'closed';
  }

  isClosed(): boolean {
    return this.#phase === 'closed';
  }
}

export class InspectorSections {
  readonly #links = new WeakMap<HTMLInputElement | HTMLTextAreaElement, WikiLinkSuggest>();
  readonly #app: App;
  readonly #state: AppState;
  readonly #interactionOwnership: InteractionOwnershipPort;
  readonly #host: InspectorSectionsOptions['host'];
  readonly #commands: InspectorSectionsOptions['commands'];
  #titleComponent: Component | undefined;
  #descriptionComponent: Component | undefined;
  #titleUpdate: (() => void) | undefined;
  #descriptionUpdate: (() => void) | undefined;
  #renderedTask: TaskLike | undefined;
  #subSection: HTMLElement | undefined;
  #subList: HTMLElement | undefined;
  #commentSection: HTMLElement | undefined;
  #commentList: HTMLElement | undefined;
  #subRows: Array<{
    row: HTMLElement;
    owner: InspectorTaskOwner;
    snapshot: SubtaskSnapshot;
    component: Component;
  }> = [];
  #commentRows: InspectorCommentRow[] = [];
  #commentOrder: boolean | undefined;
  #commentZone: string | undefined;
  readonly #rowsByElement = new WeakMap<HTMLElement, InspectorCommentRow>();

  readonly #editors = new Map<
    HTMLElement,
    {
      parent: Component;
      component: Component;
      onReorder: ((proof: OwnedTaskSelectionProof) => void) | undefined;
    }
  >();

  #editorOwner(
    element: HTMLElement,
    parent = this.#host.component(),
    onReorder?: (proof: OwnedTaskSelectionProof) => void,
  ): Component {
    const component = parent.addChild(new Component());
    this.#editors.set(element, { parent, component, onReorder });
    component.register(() => {
      this.#editors.delete(element);
      element.remove();
    });
    return component;
  }

  #releaseEditor(element: HTMLElement): void {
    const owner = this.#editors.get(element);
    if (owner !== undefined) owner.parent.removeChild(owner.component);
  }

  destroy(): void {
    for (const element of this.#editors.keys()) this.#releaseEditor(element);
    for (const { component } of [...this.#subRows, ...this.#commentRows])
      this.#host.component().removeChild(component);
    if (this.#titleComponent !== undefined)
      this.#host.component().removeChild(this.#titleComponent);
    if (this.#descriptionComponent !== undefined)
      this.#host.component().removeChild(this.#descriptionComponent);
    this.#titleComponent = undefined;
    this.#descriptionComponent = undefined;
    this.#titleUpdate = undefined;
    this.#descriptionUpdate = undefined;
    this.#renderedTask = undefined;
    this.#subRows = [];
    this.#commentRows = [];
    this.#commentOrder = undefined;
    this.#subSection = undefined;
    this.#subList = undefined;
    this.#commentSection = undefined;
    this.#commentList = undefined;
  }

  #sameSubtaskContent(previous: SubtaskSnapshot, next: TaskLike): boolean {
    return (
      previous.markdownTitle === next.markdownTitle &&
      previous.subtasks.length === next.subtasks.length &&
      previous.comments.length === next.comments.length &&
      previous.subtasks.filter((child) => child.status === 'done').length ===
        next.subtasks.filter((child) => child.status === 'done').length
    );
  }

  update(task: TaskLike, context?: CommentTimeContext, proof?: OwnedTaskSelectionProof): void {
    this.#updateText(task);
    const list = this.#subList;
    const comments = this.#commentList;
    if (list === undefined || comments === undefined) return;
    this.#updateSubtasks(list, task);
    this.#updateComments(comments, task, context, proof);
    this.#advanceReorderedEditors(proof);
    this.#updateCount(
      this.#subSection,
      task.subtasks.length === 0
        ? ''
        : `${task.subtasks.filter((child) => child.status === 'done').length}/${task.subtasks.length}`,
    );
    this.#updateCount(
      this.#commentSection,
      task.comments.length === 0 ? '' : String(task.comments.length),
    );
  }

  #advanceReorderedEditors(proof: OwnedTaskSelectionProof | undefined): void {
    if (proof?.reordersSubtasks !== true) return;
    for (const editor of this.#editors.values()) editor.onReorder?.(proof);
  }

  commentFor(row: HTMLElement): TaskCommentSnapshot | undefined {
    return this.#rowsByElement.get(row)?.comment;
  }

  commentRow(ref: CommentRef): InspectorCommentRow | undefined {
    return this.#commentRows.find(
      (candidate) =>
        candidate.comment.ref.relativeLine === ref.relativeLine &&
        candidate.comment.ref.originalMarkdown === ref.originalMarkdown &&
        JSON.stringify(candidate.comment.ref.parent) === JSON.stringify(ref.parent),
    );
  }

  consumeCommentEditor(ref: CommentRef): void {
    const entry = this.commentRow(ref);
    const editor = entry?.row.querySelector<HTMLElement>('.abyss-comment-edit-input');
    if (entry === undefined || editor === null || editor === undefined) return;
    this.#releaseEditor(editor);
    entry.update();
  }

  // Keep the model in note order so edits and undo always address the original comment.
  orderComments(latest: boolean): void {
    const list = this.#commentList;
    if (list === undefined || this.#commentOrder === latest) return;
    this.#commentOrder = latest;
    // A legacy day represents the start of that local day. Compare instants by epoch
    // within the day, even when clocks move back. Most notes only contain instants.
    const mixed = this.#commentRows.some(({ comment }) => comment.timestamp?.precision === 'day');
    let calendar: Intl.DateTimeFormat | undefined;
    const entries = this.#commentRows.map((entry) => {
      const stamp = entry.comment.timestamp;
      if (stamp === undefined) return { entry, day: '', time: undefined };
      if (stamp.precision === 'day') return { entry, day: stamp.value, time: -Infinity };
      if (mixed) calendar ??= new Intl.DateTimeFormat('sv-SE', { timeZone: this.#commentZone });
      return { entry, day: calendar?.format(stamp.epochMs) ?? '', time: stamp.epochMs };
    });
    // Undated entries stay in their note slots. Only date-bearing rows can be ranked by time.
    const dated = entries
      .filter((e) => e.time !== undefined)
      .sort((a, b) => {
        if (a.day !== b.day) return a.day.localeCompare(b.day);
        return a.time === b.time ? 0 : a.time - b.time;
      });
    let at = 0;
    for (const [index, item] of entries.entries()) {
      if (item.time === undefined) continue;
      entries[index] = dated[at++] ?? item;
    }
    if (latest) entries.reverse();
    let before = this.#firstCommentSlot(list, latest);
    for (const { entry } of entries) {
      if (entry.row !== before) list.insertBefore(entry.row, before);
      before = entry.row.nextElementSibling;
    }
  }

  #firstCommentSlot(list: HTMLElement, latest: boolean): Element | null {
    if (!latest) return list.firstElementChild;
    const input = list.querySelector('.abyss-comment-input');
    if (input === null) return list.firstElementChild;
    if (list.firstElementChild !== input) list.prepend(input);
    return input.nextElementSibling;
  }

  #updateComments(
    list: HTMLElement,
    task: TaskLike,
    context?: CommentTimeContext,
    proof?: OwnedTaskSelectionProof,
  ): void {
    this.#commentOrder = undefined;
    this.#commentZone = context?.timeZone;
    if (proof !== undefined)
      this.#commentRows = this.#commentRows.filter((entry) => {
        const successor = proof.commentSuccessor(entry.comment);
        if (successor !== undefined) return true;
        entry.row.remove();
        this.#host.component().removeChild(entry.component);
        return false;
      });
    task.comments.forEach((comment, index) => {
      const entry = this.#commentRows[index];
      if (entry === undefined) this.#renderComment(list, comment, task, context);
      else {
        const changed = entry.comment.text !== comment.text;
        entry.comment = comment;
        if (changed && entry.row.querySelector('.abyss-comment-edit-input') === null)
          entry.update();
      }
    });
  }

  #updateText(task: TaskLike): void {
    const previous = this.#renderedTask;
    if (previous?.markdownTitle !== task.markdownTitle) this.#titleUpdate?.();
    if (previous?.description !== task.description) this.#descriptionUpdate?.();
    this.#renderedTask = task;
  }

  #updateSubtasks(list: HTMLElement, task: TaskLike): void {
    const children = new Set<TaskLike>(task.subtasks);
    const entries = this.#subRows;
    const retained = new Map<TaskLike, (typeof entries)[number]>();
    this.#subRows = entries.filter((entry) => {
      const current = entry.owner.current;
      if (
        current !== undefined &&
        children.has(current) &&
        this.#sameSubtaskContent(entry.snapshot, current)
      ) {
        retained.set(current, entry);
        return true;
      }
      entry.row.remove();
      this.#host.component().removeChild(entry.component);
      return false;
    });
    task.subtasks.forEach((sub, index) => {
      let entry = retained.get(sub);
      if (entry === undefined) {
        this.#renderSubTask(list, sub, task);
        entry = this.#subRows[this.#subRows.length - 1];
      }
      if (entry !== undefined) {
        if (list.children[index] !== entry.row)
          list.insertBefore(entry.row, list.children[index] ?? null);
        entry.snapshot = sub;
        entry.row
          .querySelector('.abyss-subtask-label')
          ?.classList.toggle('is-done', sub.status === 'done');
      }
    });
  }

  #updateCount(section: HTMLElement | undefined, text: string): void {
    const header = section?.querySelector<HTMLElement>('.abyss-right-section-header');
    if (header === undefined || header === null) return;
    const count = header.querySelector<HTMLElement>('.abyss-right-section-count');
    if (text === '') count?.remove();
    else (count ?? header.createSpan({ cls: 'abyss-right-section-count' })).setText(text);
  }

  #draggingSub: SubtaskSnapshot | null = null;

  constructor(options: InspectorSectionsOptions) {
    this.#app = options.app;
    this.#state = options.state;
    this.#interactionOwnership = options.interactionOwnership;
    this.#host = options.host;
    this.#commands = options.commands;
  }

  #enableTaskDrop(
    element: HTMLElement,
    owner: InspectorTaskOwner,
    onLinks: (task: TaskLike, links: string) => void,
  ): void {
    this.#host.component().register(
      enableAttachmentDrop(element, {
        app: this.#app,
        capture: () => {
          const task = owner.current;
          return task === undefined
            ? undefined
            : {
                sourcePath: rootTaskRef(task).filePath,
                onLinks: (links) => {
                  onLinks(task, links);
                },
              };
        },
      }),
    );
  }

  #enableWikiLinks(
    input: HTMLInputElement | HTMLTextAreaElement,
    task: TaskLike,
    component = this.#host.component(),
  ): void {
    const owner = this.#host.taskOwner(task);
    const links = new WikiLinkSuggest({
      app: this.#app,
      input,
      viewportContainers: Platform.isMobile
        ? inspectorScrollContainers(this.#host.root(), input)
        : [],
      interactionOwnership: this.#interactionOwnership,
      sourcePath: () => {
        const current = owner.current;
        return current === undefined ? undefined : rootTaskRef(current).filePath;
      },
    });
    this.#links.set(input, links);
    component.register(() => {
      links.destroy();
      this.#links.delete(input);
    });
  }

  #enablePaste(
    el: HTMLTextAreaElement,
    task: TaskLike,
    captureSession: () => () => boolean = () => () => true,
    component = this.#host.component(),
  ): void {
    component.register(
      enableAttachmentPaste(el, {
        app: this.#app,
        capture: () => {
          const isCurrent = captureSession();
          if (!el.isConnected || !isCurrent()) return undefined;
          return {
            sourcePath: rootTaskRef(task).filePath,
            isCurrent: () => el.isConnected && isCurrent(),
            onInsert: (links) => {
              if (!el.isConnected || !isCurrent()) return;
              insertAtCaret(el, links);
              if (el.hasClass('abyss-comment-edit-input')) growCommentEditor(el);
            },
          };
        },
      }),
    );
  }

  editLink(task: TaskLike, occ: number, token: LinkToken): void {
    const target = taskNodeRef(task);
    new LinkEditModal(
      this.#app,
      token,
      (newRaw) => {
        runAsyncAction(this.#commands.executeLinkEdit({ type: 'title', target }, occ, newRaw));
      },
      rootTaskRef(task).filePath,
      this.#interactionOwnership,
    ).open();
  }

  /** Edit a target-scoped link through the same revision-confirming task API as title edits. */
  #editLinkInString(
    target: TaskTextTarget,
    occ: number,
    token: LinkToken,
    sourcePath: string,
  ): void {
    new LinkEditModal(
      this.#app,
      token,
      (newRaw) => {
        runAsyncAction(this.#commands.executeLinkEdit(target, occ, newRaw));
      },
      sourcePath,
      this.#interactionOwnership,
    ).open();
  }

  #renderDescriptionBlock(section: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const view = section.createDiv({ cls: 'abyss-right-desc abyss-right-desc-view' });
    this.#enableTaskDrop(view, owner, (current, links) => {
      const description = current.description ?? '';
      runAsyncAction(
        this.#commands.updateDescription(
          current,
          description.trim().length > 0 ? `${description} ${links}` : links,
        ),
      );
    });
    const showView = (): void => {
      const current = owner.current;
      if (current !== undefined) this.#showDescription(view, current);
    };
    view.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('a') != null) return; // let links navigate
      const current = owner.current;
      if (current !== undefined) this.#enterDescriptionEdit(section, view, current, showView);
    });
    this.#descriptionUpdate = showView;
    showView();
  }

  #enterDescriptionEdit(
    section: HTMLElement,
    view: HTMLElement,
    task: TaskLike,
    showView: () => void,
  ): void {
    const owner = this.#host.taskOwner(task);
    let currentTask = task;
    const advanceTarget = (proof?: OwnedTaskSelectionProof): void => {
      const next = proof === undefined ? owner.current : proof.successor(currentTask);
      if (next !== undefined) currentTask = next;
    };
    const start = renderedHeight(view);
    view.hide();
    const textarea = section.createEl('textarea', {
      cls: 'abyss-right-desc abyss-right-desc-edit',
    });
    view.insertAdjacentElement('afterend', textarea);
    const lifecycle = new AsyncEditLifecycle();
    textarea.value = task.description ?? '';
    const editorOwner = this.#editorOwner(textarea, undefined, advanceTarget);
    const name = createControlName(textarea, section);
    name.setText(uiText('description'));
    editorOwner.register(() => {
      name.remove();
      lifecycle.close();
    });
    this.#enablePaste(textarea, task, () => () => !lifecycle.isClosed(), editorOwner);
    this.#enableWikiLinks(textarea, task, editorOwner);
    textarea.rows = 1;
    if (start > 0) textarea.setCssStyles({ height: `${start}px` });
    fitCommentEditor(textarea, editorOwner);
    textarea.ownerDocument.defaultView?.setTimeout(() => {
      textarea.focus();
    }, 0);
    const close = (): void => {
      this.#releaseEditor(textarea);
      view.show();
      showView();
    };
    const isCurrent = (): boolean => !lifecycle.isClosed() && textarea.isConnected;
    const finish = async (): Promise<void> => {
      if (!lifecycle.begin()) return;
      await whenPasteSettled(textarea);
      if (!isCurrent()) return;
      const value = textarea.value;
      const changed = value !== (currentTask.description ?? '');
      const committed = !changed || (await this.#commands.updateDescription(currentTask, value));
      if (!isCurrent()) return;
      if (committed) advanceTarget();
      if (!committed || textarea.value !== value) {
        lifecycle.retry();
        if (!committed) textarea.focus();
        return;
      }
      close();
    };
    textarea.addEventListener('blur', () => {
      runAsyncAction(finish());
    });
    textarea.addEventListener('keydown', (event) => {
      if (isImeOwnedEvent(event)) return;
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Escape') {
        event.preventDefault();
        if (event.key === 'Escape') close();
        else runAsyncAction(finish());
      }
    });
  }

  #showDescription(view: HTMLElement, task: TaskLike): void {
    if (this.#descriptionComponent !== undefined)
      this.#host.component().removeChild(this.#descriptionComponent);
    this.#descriptionComponent = this.#host.component().addChild(new Component());
    const owner = this.#host.taskOwner(task);
    const description = task.description ?? '';
    if (description.trim().length === 0) {
      view.empty();
      view.addClass('abyss-right-desc-empty');
      view.setText(uiText('addADescription'));
      return;
    }
    view.removeClass('abyss-right-desc-empty');
    renderTaskDescriptionText(view, description, {
      app: this.#app,
      sourcePath: rootTaskRef(task).filePath,
      component: this.#descriptionComponent,
      onEditLink: (occurrence, token) => {
        const current = owner.current;
        if (current === undefined) return;
        const target = taskNodeRef(current);
        this.#editLinkInString(
          { type: 'description', target },
          occurrence,
          token,
          rootTaskRef(task).filePath,
        );
      },
    });
  }

  renderDescriptionSection(task: TaskLike, container?: HTMLElement): void {
    if (container !== undefined) {
      this.#renderDescriptionBlock(container, task);
      return;
    }
    const descSection = this.#host.root().createDiv({ cls: 'abyss-right-section' });
    const descHeader = descSection.createDiv({ cls: 'abyss-right-section-header' });
    descHeader.createSpan({ cls: 'abyss-right-section-label', text: uiText('description') });
    this.#renderDescriptionBlock(descSection, task);
  }

  renderSubtaskSection(task: TaskLike): void {
    const subSection = this.#host.root().createDiv({
      cls: 'abyss-right-section abyss-subtask-section',
    });
    const subHeader = subSection.createDiv({ cls: 'abyss-right-section-header' });
    subHeader.createSpan({ cls: 'abyss-right-section-label', text: uiText('subTasks') });
    const totalSubs = task.subtasks.length;
    if (totalSubs > 0) {
      const doneSubs = task.subtasks.filter((s) => s.status === 'done').length;
      subHeader.createSpan({
        cls: 'abyss-right-section-count',
        text: `${doneSubs}/${totalSubs}`,
      });
    }
    this.#subSection = subSection;
    const subList = subSection.createDiv({ cls: 'abyss-subtask-list' });
    this.#subList = subList;
    for (const sub of task.subtasks) this.#renderSubTask(subList, sub, task);
    this.#renderAddSubtaskControl(subSection, task);
    this.#host.bindHierarchyDrop(subSection, task);
  }

  #renderAddSubtaskControl(subSection: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const toolbar = subSection.closest('.abyss-inspector') !== null;
    const addSubRow = toolbar
      ? subSection.createEl('button', {
          cls: 'clickable-icon abyss-inspector-add abyss-subtask-add-row',
          attr: { type: 'button', 'aria-label': uiText('addSubTask') },
        })
      : subSection.createDiv({ cls: 'abyss-subtask-add-row' });
    if (toolbar) setIcon(addSubRow.createSpan({ cls: 'abyss-subtask-add-label' }), 'plus');
    else {
      addSubRow.createSpan({ cls: 'abyss-subtask-add-icon', text: '+' });
      addSubRow.createSpan({ cls: 'abyss-subtask-add-label', text: uiText('addSubTask') });
    }
    addSubRow.addEventListener('click', () => {
      const current = owner.current;
      const existing = subSection.querySelector<HTMLInputElement>('.abyss-subtask-new-input');
      if (existing !== null) {
        existing.focus();
        revealEntry(existing);
      } else if (current !== undefined) this.#openSubtaskInput(subSection, addSubRow, current);
    });
  }

  #openSubtaskInput(section: HTMLElement, trigger: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const height = renderedHeight(trigger);
    if (!trigger.hasClass('abyss-inspector-add')) trigger.addClass('abyss-subtask-add-row--hidden');
    const parent = trigger.hasClass('abyss-inspector-add') ? (this.#subList ?? section) : section;
    const input = parent.createEl('input', {
      cls: 'abyss-subtask-new-input',
      // Android's default Next action changes focus without sending the Enter that adds the draft.
      attr: { type: 'text', placeholder: uiText('newSubTask'), enterkeyhint: 'enter' },
    });
    if (height > 0) input.setCssStyles({ height: `${height}px` });
    const lifecycle = new AsyncEditLifecycle();
    const editorOwner = this.#editorOwner(input);
    this.#enableWikiLinks(input, task, editorOwner);
    let retired = false;
    const close = (): void => {
      if (lifecycle.isClosed()) return;
      lifecycle.close();
      removeDismissal();
      this.#releaseEditor(input);
      trigger.removeClass('abyss-subtask-add-row--hidden');
    };
    const commit = async (): Promise<void> => {
      const text = input.value.trim();
      if (retired || text === '' || !lifecycle.begin()) return;
      const current = owner.current;
      if (current === undefined) return;
      await this.#commands.addSubTask(current, text, input);
      if (lifecycle.isClosed() || !input.isConnected) return;
      lifecycle.retry();
      revealEntry(input);
    };
    const removeDismissal = this.#registerEntryDismissal(input, task, 'new-subtask', {
      close,
      component: editorOwner,
      retire: () => {
        retired = true;
      },
    });
    editorOwner.register(() => {
      lifecycle.close();
    });
    input.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !isImeOwnedEvent(event)) {
        event.preventDefault();
        runAsyncAction(commit());
      }
    });
    input.focus();
    revealEntry(input);
  }

  #toolbarEvent(input: HTMLElement, event: Event): boolean {
    const win = input.ownerDocument.defaultView;
    const target = event.target;
    return (
      win !== null &&
      target instanceof win.Element &&
      target
        .closest('.abyss-inspector-tabs,.abyss-inspector-tools')
        ?.closest('.abyss-inspector') === input.closest('.abyss-inspector')
    );
  }
  #isEntryExit(
    input: HTMLInputElement | HTMLTextAreaElement,
    kind: 'new-subtask' | 'new-comment',
    event: Event,
  ): boolean {
    if (this.#toolbarEvent(input, event)) return false;
    return (
      input.isConnected &&
      event.target !== input &&
      this.#links.get(input)?.owns(event.target) !== true &&
      (event.type === 'focusin' ||
        kind === 'new-subtask' ||
        input.ownerDocument.activeElement === input)
    );
  }

  #registerEntryDismissal(
    input: HTMLInputElement | HTMLTextAreaElement,
    task: TaskLike,
    kind: 'new-subtask' | 'new-comment',
    options: { close: () => void; component?: Component; retire?: () => void },
  ): () => void {
    const { close, component = this.#host.component(), retire } = options;
    const owner = this.#host.taskOwner(task);
    const document = input.ownerDocument;
    let deferredClose = false;
    let timer: number | undefined;
    const retireSubmission = (cancel: boolean): void => {
      retire?.();
      const current = owner.current;
      if (current !== undefined)
        this.#host.dismissEntrySubmission(
          kind,
          taskNodeRef(current),
          cancel ? 'cancelled' : 'outside',
        );
      this.#host.cancelRestoredDraftFocus(document);
    };
    const dismiss = (): void => {
      retireSubmission(true);
      close();
    };
    const finishGesture = (): void => {
      if (deferredClose && timer === undefined) timer = document.defaultView?.setTimeout(close, 0);
    };
    const outside = (event: Event): void => {
      if (deferredClose) return;
      if (this.#isEntryExit(input, kind, event)) {
        retireSubmission(false);
        if (
          kind === 'new-subtask' &&
          event.type === 'pointerdown' &&
          (event as PointerEvent).button === 2
        ) {
          deferredClose = true;
        } else close();
      }
    };
    const escape = (raw: Event): void => {
      const event = raw as KeyboardEvent;
      if (event.key !== 'Escape' || isImeOwnedEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    document.addEventListener('contextmenu', finishGesture);
    document.addEventListener('pointerup', finishGesture);
    document.addEventListener('pointercancel', finishGesture);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    input.addEventListener('keydown', escape);
    let listening = true;
    const cleanup = (): void => {
      if (!listening) return;
      listening = false;
      if (timer !== undefined) document.defaultView?.clearTimeout(timer);
      document.removeEventListener('contextmenu', finishGesture);
      document.removeEventListener('pointerup', finishGesture);
      document.removeEventListener('pointercancel', finishGesture);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      input.removeEventListener('keydown', escape);
    };
    component.register(cleanup);
    return cleanup;
  }

  #addCommentControl(section: HTMLElement, input: HTMLTextAreaElement): void {
    if (section.closest('.abyss-inspector') === null) return;
    const add = section.createEl('button', {
      cls: 'clickable-icon abyss-inspector-add',
      attr: { type: 'button', 'aria-label': uiText('writeAComment') },
    });
    setIcon(add, 'plus');
    input.addClass('is-collapsed');
    input.addEventListener('focus', () => {
      input.removeClass('is-collapsed');
    });
    add.addEventListener('click', () => {
      input.removeClass('is-collapsed');
      input.focus();
      revealEntry(input);
    });
  }

  renderCommentSection(task: TaskLike, commentTimeContext?: CommentTimeContext): void {
    const owner = this.#host.taskOwner(task);
    const commentSection = this.#host
      .root()
      .createDiv({ cls: 'abyss-right-section abyss-inspector-comments' });
    const commentHeader = commentSection.createDiv({ cls: 'abyss-right-section-header' });
    commentHeader.createSpan({ cls: 'abyss-right-section-label', text: uiText('comments') });
    if (task.comments.length > 0) this.#updateCount(commentSection, String(task.comments.length));
    this.#commentSection = commentSection;
    const commentList = commentSection.createDiv({ cls: 'abyss-comment-list' });
    this.#commentList = commentList;
    this.#commentZone = commentTimeContext?.timeZone;
    for (const comment of task.comments) {
      this.#renderComment(commentList, comment, task, commentTimeContext);
    }
    const parent =
      commentSection.closest('.abyss-inspector') === null ? commentSection : commentList;
    const commentInput = parent.createEl('textarea', {
      cls: 'abyss-comment-input',
      attr: { placeholder: uiText('writeAComment'), rows: '2' },
    });
    this.#addCommentControl(commentSection, commentInput);
    this.#enableWikiLinks(commentInput, task);
    this.#host.component().register(
      enableAttachmentDrop(commentInput, {
        app: this.#app,
        sourcePath: rootTaskRef(task).filePath,
        onLinks: (links) => {
          commentInput.value = commentInput.value === '' ? links : `${commentInput.value} ${links}`;
          commentInput.focus();
        },
      }),
    );
    let session = 0;
    let submittingSession: number | undefined;
    this.#enablePaste(commentInput, task, () => {
      const capturedSession = session;
      return () => capturedSession === session && owner.current !== undefined;
    });
    this.#registerEntryDismissal(commentInput, task, 'new-comment', {
      close: () => {
        session++;
        commentInput.blur();
        if (commentInput.value === '' && commentSection.closest('.abyss-inspector') !== null)
          commentInput.addClass('is-collapsed');
      },
    });
    commentInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey && !isImeOwnedEvent(e)) {
        e.preventDefault();
        const current = owner.current;
        if (submittingSession === session || current === undefined) return;
        const capturedSession = session;
        submittingSession = capturedSession;
        runAsyncAction(
          (async () => {
            try {
              await whenPasteSettled(commentInput);
              if (
                !commentInput.isConnected ||
                owner.current === undefined ||
                capturedSession !== session
              )
                return;
              const text = commentInput.value;
              if (normalizeCommentText(text).type !== 'empty') {
                await this.#commands.addComment(owner.current, text, commentList, commentInput);
                revealEntry(commentInput);
              }
            } finally {
              if (submittingSession === capturedSession) submittingSession = undefined;
            }
          })(),
        );
      }
    });
  }

  renderTitleBlock(header: HTMLElement, task: TaskLike): void {
    const owner = this.#host.taskOwner(task);
    const view = header.createDiv({ cls: 'abyss-right-title abyss-right-title-view' });
    this.#enableTaskDrop(view, owner, (current, links) => {
      runAsyncAction(this.#commands.appendToTitle(current, links));
    });
    const renderView = (): void => {
      const current = owner.current;
      if (current === undefined) return;
      if (this.#titleComponent !== undefined)
        this.#host.component().removeChild(this.#titleComponent);
      this.#titleComponent = this.#host.component().addChild(new Component());
      renderTaskText(view, current.markdownTitle, {
        presentation: 'title',
        app: this.#app,
        sourcePath: rootTaskRef(task).filePath,
        component: this.#titleComponent,
        onEditLink: (occ, token) => {
          const current = owner.current;
          if (current !== undefined) this.editLink(current, occ, token);
        },
      });
    };
    this.#titleUpdate = renderView;
    this.#renderedTask = task;
    renderView();

    // Click on empty space / non-link text enters edit mode.
    view.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('a') != null) return; // let links navigate
      const current = owner.current;
      if (current !== undefined) this.#enterTitleEdit(header, view, current, renderView);
    });
  }

  #enterTitleEdit(
    header: HTMLElement,
    view: HTMLElement,
    task: TaskLike,
    renderView: () => void,
  ): void {
    const owner = this.#host.taskOwner(task);
    let currentTask = task;
    const advanceTarget = (proof?: OwnedTaskSelectionProof): void => {
      const next = proof === undefined ? owner.current : proof.successor(currentTask);
      if (next !== undefined) currentTask = next;
    };
    // Opening preserves the rendered slot; typing can grow it for the complete source.
    const startHeight = renderedHeight(view);
    view.hide();
    const ta = inspectorTitleEditor(header, startHeight);
    view.insertAdjacentElement('afterend', ta);
    ta.value = task.markdownTitle;
    const editorOwner = this.#editorOwner(ta, undefined, advanceTarget);
    const name = createControlName(ta, header);
    name.setText(uiText('title'));
    growCommentEditor(ta);
    this.#enablePaste(ta, task, () => () => !lifecycle.isClosed(), editorOwner);
    this.#enableWikiLinks(ta, task, editorOwner);
    ta.ownerDocument.defaultView?.setTimeout(() => {
      ta.focus();
    }, 0);

    const lifecycle = new AsyncEditLifecycle();
    editorOwner.register(() => {
      name.remove();
      lifecycle.close();
    });
    const isCurrent = (): boolean => !lifecycle.isClosed() && ta.isConnected;
    const finish = async (save: boolean): Promise<void> => {
      if (!lifecycle.begin()) return;
      // Let any in-flight paste insert its link into the value before we save/remove.
      await whenPasteSettled(ta);
      if (!isCurrent()) return;
      const submitted = ta.value;
      const changed = save && submitted !== currentTask.markdownTitle;
      const saved = !changed || (await this.#commands.saveTaskTitle(currentTask, submitted.trim()));
      if (!isCurrent()) return;
      if (saved) advanceTarget();
      if (!saved || ta.value !== submitted) {
        lifecycle.retry();
        if (!saved) ta.focus();
        return;
      }
      view.style.removeProperty('height');
      this.#releaseEditor(ta);
      view.show();
      renderView();
    };
    ta.addEventListener('blur', () => {
      runAsyncAction(finish(true));
    });
    ta.addEventListener('keydown', (e) => {
      if (isImeOwnedEvent(e)) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        runAsyncAction(finish(true));
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        runAsyncAction(finish(false));
      }
    });
  }

  #renderSubTask(container: HTMLElement, sub: SubtaskSnapshot, parentTask: TaskLike): void {
    const component = this.#host.component().addChild(new Component());
    const owner = this.#host.taskOwner(sub);
    const row = container.createDiv({
      cls: 'abyss-subtask-row',
      attr: { draggable: 'true', tabindex: '-1' },
    });
    this.#subRows.push({ row, owner, snapshot: sub, component });
    let closeMenu: (() => void) | undefined;
    component.register(() => closeMenu?.());
    component.registerDomEvent(row, 'contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const current = owner.current;
      if (current !== undefined) {
        closeMenu?.();
        closeMenu = this.#host.openTaskContextMenu(event, current, row);
      }
    });
    this.#bindSubtaskDragAndDrop(row, container, { sub, parentTask }, component);
    this.#host.renderTaskStatusMarker(row, sub);
    this.#renderSubtaskContent(row, sub, component);
  }

  #bindSubtaskDragAndDrop(
    row: HTMLElement,
    container: HTMLElement,
    tasks: { sub: SubtaskSnapshot; parentTask: TaskLike },
    component: Component,
  ): void {
    const { sub, parentTask } = tasks;
    const owner = this.#host.taskOwner(sub);
    const parentOwner = this.#host.taskOwner(parentTask);
    component.registerDomEvent(row, 'dragstart', (e) => {
      const current = owner.current;
      if (current !== undefined && !('source' in current))
        this.#startSubtaskDrag(row, container, current, e);
    });

    component.registerDomEvent(row, 'dragover', (e) => {
      const current = owner.current;
      if (
        current === undefined ||
        'source' in current ||
        this.#draggingSub == null ||
        this.#draggingSub.ref.relativeLine === current.ref.relativeLine
      )
        return;
      e.preventDefault();
      const rect = row.getBoundingClientRect();
      const isAbove = e.clientY < rect.top + rect.height / 2;
      // Clear indicators on all siblings first
      container.querySelectorAll('.drop-above,.drop-below').forEach((el) => {
        el.removeClass('drop-above', 'drop-below');
      });
      row.addClass(isAbove ? 'drop-above' : 'drop-below');
    });

    component.registerDomEvent(row, 'dragleave', (e) => {
      if (!row.contains(e.relatedTarget as Node)) {
        row.removeClass('drop-above', 'drop-below');
      }
    });

    component.registerDomEvent(row, 'drop', (e) => {
      const dragged = this.#draggingSub;
      const current = owner.current;
      if (
        current === undefined ||
        'source' in current ||
        dragged == null ||
        dragged.ref.relativeLine === current.ref.relativeLine
      )
        return;
      e.preventDefault();
      const position = row.hasClass('drop-above') ? 'before' : 'after';
      row.removeClass('drop-above', 'drop-below');
      const parent = parentOwner.current;
      if (parent !== undefined)
        runAsyncAction(this.#commands.reorderSubTask(parent, dragged, current, position));
    });
  }

  #startSubtaskDrag(
    row: HTMLElement,
    container: HTMLElement,
    sub: SubtaskSnapshot,
    event: DragEvent,
  ): void {
    this.#host.finishTaskDrag();
    this.#draggingSub = sub;
    row.addClass('is-dragging');
    event.dataTransfer?.setData('text/plain', String(sub.ref.relativeLine));
    const stack = this.#state.get('taskStack');
    const root = stack[0];
    if (root !== undefined && 'source' in root) {
      this.#host.setTaskDragCleanup(
        startTaskNodeDrag(this.#state, this.#host.root(), row, {
          payload: {
            source: 'inspector-subtask',
            task: {
              root,
              path: [...stack.filter((node): node is SubtaskSnapshot => !('source' in node)), sub],
              node: sub,
              target: taskNodeRef(sub),
            },
          },
          onEnd: () => {
            this.#draggingSub = null;
            row.removeClass('is-dragging');
            container.querySelectorAll('.drop-above,.drop-below').forEach((element) => {
              element.removeClass('drop-above', 'drop-below');
            });
          },
        }),
      );
    }
  }

  #renderSubtaskContent(row: HTMLElement, sub: SubtaskSnapshot, component: Component): void {
    const owner = this.#host.taskOwner(sub);
    const content = row.createDiv({ cls: 'abyss-subtask-content' });
    const titleRow = content.createDiv({ cls: 'abyss-subtask-title-row' });
    const { element: label } = renderSubtaskTitleText(titleRow, sub, {
      app: this.#app,
      sourcePath: rootTaskRef(sub).filePath,
      component,
      onEditLink: (occ, token) => {
        const current = owner.current;
        if (current !== undefined) this.editLink(current, occ, token);
      },
    });
    component.registerDomEvent(label, 'click', () => {
      const stack = this.#state.get('taskStack');
      const current = owner.current;
      if (current !== undefined) this.#state.navigateInspectorSelection([...stack, current]);
    });
    renderRowRemove(
      titleRow,
      'abyss-subtask-remove',
      { label: uiText('deleteSubTask'), failure: uiText('couldNotDeleteSubTask') },
      async () => {
        const current = owner.current;
        if (current !== undefined) await this.#commands.deleteTask(current);
      },
    );

    // Progress + comment count indicators
    const subCount = sub.subtasks.length;
    const commentCount = sub.comments.length;
    if (subCount > 0 || commentCount > 0) {
      const subMeta = content.createDiv({ cls: 'abyss-subtask-meta' });
      if (subCount > 0) {
        const done = sub.subtasks.filter((s) => s.status === 'done').length;
        subMeta.createSpan({ cls: 'abyss-subtask-progress', text: `${done}/${subCount}` });
      }
      if (commentCount > 0) {
        subMeta.createSpan({
          cls: 'abyss-subtask-comment-count',
          text: `💬 ${commentCount}`,
        });
      }
    }
  }

  #renderComment(
    container: HTMLElement,
    comment: TaskCommentSnapshot,
    task: TaskLike,
    commentTimeContext?: CommentTimeContext,
  ): void {
    const component = this.#host.component().addChild(new Component());
    const owner = this.#host.taskOwner(task);
    const row = container.createDiv({ cls: 'abyss-comment-row' });
    const entry: InspectorCommentRow = {
      row,
      comment,
      component,
      textComponent: undefined,
      update: () => {},
      expanded: false,
      disclosure: undefined,
    };
    this.#commentRows.push(entry);
    this.#rowsByElement.set(row, entry);
    component.register(
      enableAttachmentDrop(row, {
        app: this.#app,
        capture: () => {
          const current = owner.current;
          const captured = entry.comment;
          return current === undefined
            ? undefined
            : {
                sourcePath: rootTaskRef(current).filePath,
                onLinks: (links) => {
                  runAsyncAction(
                    this.#commands.updateComment(current, captured, `${captured.text} ${links}`),
                  );
                },
              };
        },
      }),
    );
    if (comment.timestamp != null && commentTimeContext != null) {
      row.createSpan({
        cls: 'abyss-comment-date',
        text: formatCommentTimeLabel({ timestamp: comment.timestamp, ...commentTimeContext }),
      });
    }
    const showText = (): void => {
      const current = owner.current;
      if (current !== undefined) this.#renderCommentText(row, entry, current, showText);
    };
    entry.update = showText;
    showText();
  }

  #renderCommentText(
    row: HTMLElement,
    entry: InspectorCommentRow,
    task: TaskLike,
    showText: () => void,
  ): void {
    const owner = this.#host.taskOwner(task);
    if (entry.textComponent !== undefined) entry.component.removeChild(entry.textComponent);
    entry.textComponent = entry.component.addChild(new Component());
    row.querySelector('.abyss-comment-text')?.remove();
    const { comment, textComponent: component } = entry;
    const preview = entry.expanded ? undefined : commentPreview(comment.text);
    const { element: textEl } = renderTaskCommentText(row, preview?.markdown ?? comment.text, {
      app: this.#app,
      sourcePath: rootTaskRef(task).filePath,
      component,
      onEditLink: (occurrence, token) => {
        const fullOccurrence = preview?.fullOccurrences[occurrence] ?? occurrence;
        if (owner.current === undefined || fullOccurrence < 0) return;
        this.#editLinkInString(
          { type: 'comment', ref: entry.comment.ref },
          fullOccurrence,
          token,
          rootTaskRef(task).filePath,
        );
      },
    });
    if (entry.disclosure?.parentElement === row) row.insertBefore(textEl, entry.disclosure);
    this.#renderCommentDisclosure(entry, showText);
    component.registerDomEvent(textEl, 'click', (event) => {
      if ((event.target as HTMLElement).closest('a') != null) return;
      const current = owner.current;
      if (current !== undefined) this.#openCommentEditor(row, entry, current, showText);
    });
  }

  #renderCommentDisclosure(entry: InspectorCommentRow, showText: () => void): void {
    if (/[\r\n]/u.test(entry.comment.text)) {
      let disclosure = entry.disclosure;
      if (disclosure === undefined) {
        disclosure = entry.row.createEl('button', {
          cls: 'abyss-comment-disclosure',
          attr: { type: 'button' },
        });
        entry.disclosure = disclosure;
        entry.component.registerDomEvent(disclosure, 'click', () => {
          entry.expanded = !entry.expanded;
          showText();
        });
      }
      disclosure.setText(entry.expanded ? uiText('showLess') : uiText('showMore'));
      disclosure.setAttribute('aria-expanded', String(entry.expanded));
      disclosure.setAttribute(
        'aria-label',
        entry.expanded ? uiText('collapseComment') : uiText('expandComment'),
      );
      if (disclosure.parentElement !== entry.row) entry.row.appendChild(disclosure);
    } else entry.disclosure?.remove();
  }

  #openCommentEditor(
    row: HTMLElement,
    entry: InspectorCommentRow,
    task: TaskLike,
    showText: () => void,
  ): void {
    const owner = this.#host.taskOwner(task);
    let currentTask = task;
    let currentComment = entry.comment;
    const advanceTarget = (proof?: OwnedTaskSelectionProof): void => {
      const next = proof === undefined ? owner.current : proof.successor(currentTask);
      const comment = proof === undefined ? entry.comment : proof.commentSuccessor(currentComment);
      if (next === undefined || comment === undefined) return;
      currentTask = next;
      currentComment = comment;
    };
    const textarea = replaceCommentText(row, entry.comment.text);
    const lifecycle = new AsyncEditLifecycle();
    const editorOwner = this.#editorOwner(
      textarea,
      this.#commentRows.find((entry) => entry.row === row)?.component,
      advanceTarget,
    );
    editorOwner.register(() => {
      lifecycle.close();
      row.removeClass('is-editing');
    });
    fitCommentEditor(textarea, editorOwner);
    this.#enablePaste(textarea, task, () => () => !lifecycle.isClosed(), editorOwner);
    this.#enableWikiLinks(textarea, task, editorOwner);
    const isCurrent = (): boolean => !lifecycle.isClosed() && textarea.isConnected;
    const finish = async (): Promise<void> => {
      if (!lifecycle.begin()) return;
      await whenPasteSettled(textarea);
      if (!isCurrent()) return;
      const value = textarea.value;
      if (value === currentComment.text) {
        this.#releaseEditor(textarea);
        showText();
        return;
      }
      const committed =
        normalizeCommentText(value).type === 'empty'
          ? await this.#commands.deleteComment(currentTask, currentComment)
          : await this.#commands.updateComment(currentTask, currentComment, value);
      if (!isCurrent()) return;
      if (committed) advanceTarget();
      if (!committed || textarea.value !== value) {
        lifecycle.retry();
        if (!committed) textarea.focus();
        return;
      }
      this.#releaseEditor(textarea);
      showText();
    };
    textarea.addEventListener('blur', () => {
      textarea.ownerDocument.defaultView?.setTimeout(() => {
        runAsyncAction(finish());
      }, 150);
    });
    textarea.addEventListener('keydown', (event: KeyboardEvent) => {
      if (isImeOwnedEvent(event)) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        runAsyncAction(finish());
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.#releaseEditor(textarea);
        showText();
      }
    });
    textarea.focus();
    textarea.select();
  }
}
