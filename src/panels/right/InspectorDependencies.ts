import { setIcon } from 'obsidian';
import type { AppState, TaskNodeDragPayload } from '../../app/AppState';
import { uiText } from '../../languages/messages';
import type { StatusRegistry } from '../../status/StatusRegistry';
import {
  sameTaskNodeRef,
  type DependencyDirection,
  type TaskCommand,
  type TaskDependencyProjection,
  type TaskDependencyQueryApi,
  type TaskDependencyRelation,
  type TaskNodeRef,
  type TaskSearchApi,
} from '../../tasks';
import {
  focusWithoutScroll,
  mountDependencySearch,
  type DependencyPickerCommitResult,
  type DependencySearchHandle,
} from '../../ui/dependencySearch';
import type { InlineUndoPosition } from '../../ui/inlineTaskUndo';
import {
  inspectorDependencyRow,
  inspectorDependencySection,
  inspectorDependencyTitle,
} from '../../ui/inspectorTaskElements';
import type { InteractionOwnershipPort } from '../../ui/interactionOwnership';
import type { LocalSearchScopeHost } from '../../ui/localSearchKeys';
import { runAsyncAction } from '../../ui/runAsyncAction';
import { renderStatusMarker } from '../../ui/StatusMarker';
import {
  dependencyCountPresentation,
  dependencyDirectionLabel,
  dependencyRelationPresentation,
} from '../../ui/taskDependencyPresentation';
import type { TaskDependencySearchProvider } from '../../ui/TaskDependencySearchProvider';
import { startTaskNodeDrag } from '../../ui/taskNodeDrag';
import { taskNodeRef } from '../../ui/taskSelection';
import type { InspectorPlanningSurfaces } from './InspectorPlanningSurfaces';
import { renderRowRemove } from './inspectorRowRemove';
import type { TaskLike } from './inspectorTypes';

interface InspectorDependenciesOptions {
  readonly localSearchScope?: LocalSearchScopeHost | undefined;
  readonly state: AppState;
  readonly queries: TaskDependencyQueryApi | undefined;
  readonly search: TaskSearchApi | undefined;
  readonly provider: TaskDependencySearchProvider | undefined;
  readonly statusRegistry: StatusRegistry;
  readonly interactionOwnership: InteractionOwnershipPort;
  readonly surfaces: Pick<
    InspectorPlanningSurfaces,
    | 'clearPopovers'
    | 'positionAnchoredSurface'
    | 'releasePlacement'
    | 'openDependencyStatusMenu'
    | 'refreshStatusMarkers'
    | 'closeDependencyStatusMenu'
  >;
  readonly host: {
    readonly root: () => HTMLElement;
    readonly mounted: () => boolean;
    readonly dependencyTask: (stack?: readonly TaskLike[]) => TaskLike | undefined;
    readonly preview: () => { task: TaskLike; dependencies: TaskDependencyProjection } | undefined;
    readonly isBlocked: (task: TaskLike) => boolean;
    readonly detachUndo: () => void;
    readonly renderUndo: () => void;
    readonly openBlockers: () => void;
    readonly refreshTabs: () => void;
    readonly refreshTimeBadge: () => void;
    readonly finishTaskDrag: () => void;
    readonly setTaskDragCleanup: (cleanup: () => void) => void;
  };
  readonly commands: {
    readonly executeDependencyCommand: (
      command: Extract<
        TaskCommand,
        { type: 'add-dependency' | 'remove-dependency' | 'reverse-dependency' }
      >,
      position?: InlineUndoPosition,
    ) => Promise<boolean>;
    readonly createDependencySubtask: (
      text: string,
      direction: DependencyDirection,
    ) => Promise<DependencyPickerCommitResult>;
  };
}
interface DependencyDisclosureState {
  readonly selectionKey: string;
  readonly latched: boolean;
}

interface DependencySectionInputs {
  readonly current: TaskNodeRef;
  readonly projection: TaskDependencyProjection;
  readonly directions: readonly DependencyDirection[];
  readonly key: string;
}
interface RenderedDependencySections {
  readonly root: HTMLElement;
  readonly key: string;
  readonly sections: readonly HTMLElement[];
}

function updateDependencyBadgeCounts(
  body: HTMLButtonElement,
  counts: ReturnType<typeof dependencyCountPresentation>,
): void {
  const lock = body.querySelector<HTMLElement>('.abyss-dep-lock') as HTMLElement;
  const blockedBy = body.querySelector<HTMLElement>(
    '[data-dependency-count="blocked-by"]',
  ) as HTMLElement;
  const divider = body.querySelector<HTMLElement>('.abyss-dep-divider') as HTMLElement;
  const blocks = body.querySelector<HTMLElement>('[data-dependency-count="blocks"]') as HTMLElement;
  const isEmpty = counts.blockedBy === 0 && counts.blocks === 0;
  let lockClass = 'abyss-dep-lock';
  if (counts.blockedBy > 0) lockClass += ' abyss-dep-count-blocked-by';
  else if (counts.blocks > 0) lockClass += ' abyss-dep-count-blocks';
  lock.className = lockClass;
  blockedBy.setText(String(counts.blockedBy));
  blockedBy.className = isEmpty ? 'abyss-dep-count' : 'abyss-dep-count-blocked-by';
  divider.toggleAttribute('hidden', isEmpty);
  blocks.setText(String(counts.blocks));
  blocks.className = isEmpty ? 'abyss-dep-count' : 'abyss-dep-count-blocks';
  blocks.toggleAttribute('hidden', isEmpty);
}

export class InspectorDependencies {
  readonly #localSearchScope: LocalSearchScopeHost | undefined;
  readonly #state: AppState;
  readonly #searchApi: TaskSearchApi | undefined;
  readonly #provider: TaskDependencySearchProvider | undefined;
  readonly #queries: TaskDependencyQueryApi | undefined;
  readonly #statusRegistry: StatusRegistry;
  readonly #interactionOwnership: InteractionOwnershipPort;
  readonly #surfaces: InspectorDependenciesOptions['surfaces'];
  readonly #host: InspectorDependenciesOptions['host'];
  readonly #commands: InspectorDependenciesOptions['commands'];
  #search: DependencySearchHandle | undefined;
  #searchAnchor = '.abyss-dep-badge-body';
  #disclosure: DependencyDisclosureState | undefined;
  #renderedSections: RenderedDependencySections | undefined;
  #dependencyPreviewGeneration = 0;
  #retainedSearch: DependencySearchHandle | undefined;
  #retainedFocus: HTMLElement | null = null;
  constructor(options: InspectorDependenciesOptions) {
    this.#localSearchScope = options.localSearchScope;
    this.#state = options.state;
    this.#queries = options.queries;
    this.#searchApi = options.search;
    this.#provider = options.provider;
    this.#statusRegistry = options.statusRegistry;
    this.#interactionOwnership = options.interactionOwnership;
    this.#surfaces = options.surfaces;
    this.#host = options.host;
    this.#commands = options.commands;
  }
  clearDisclosure(): void {
    this.#renderedSections = undefined;
    this.#disclosure = undefined;
  }
  cancelSearch(): void {
    if (this.#search !== undefined) {
      this.#host.root().removeClass('is-picking-dependency');
      this.#surfaces.releasePlacement(this.#search.element);
    }
    this.#search?.destroy();
    this.#search = undefined;
    this.#retainedSearch = undefined;
    this.#retainedFocus = null;
  }
  closeAttachedSearch(): void {
    if (this.#search?.element.parentElement != null) this.#search.close(false);
  }
  closeSearchSurface(surface: HTMLElement): void {
    if (surface === this.#search?.element) this.#search.close(false);
  }
  detachSearchForRender(): void {
    const search = this.#search;
    const focused = this.#host.root().ownerDocument.activeElement as HTMLElement | null;
    this.#retainedSearch = search;
    this.#retainedFocus = search?.element.contains(focused) === true ? focused : null;
    if (search !== undefined) {
      this.#surfaces.releasePlacement(search.element);
      search.detach({ forRender: true });
      search.element.remove();
    }
  }
  reattachSearchAfterRender(): void {
    const search = this.#retainedSearch;
    const focused = this.#retainedFocus;
    this.#retainedSearch = undefined;
    this.#retainedFocus = null;
    if (search !== undefined && search === this.#search) {
      this.#host.root().append(search.element);
      search.refresh();
      this.#positionDependencySearch(search.element, focused);
      search.attach();
    }
  }
  updateDisclosureSelection(stack: readonly TaskLike[], preserveLatch: boolean): void {
    const selected = stack[stack.length - 1];
    if (selected === undefined) {
      this.#disclosure = undefined;
      return;
    }
    this.#disclosure = {
      selectionKey: JSON.stringify(taskNodeRef(selected)),
      latched: preserveLatch && this.#disclosure?.latched === true,
    };
  }

  #latchDependencyDisclosure(): void {
    const disclosure = this.#disclosure;
    if (disclosure === undefined || disclosure.latched) return;
    this.#disclosure = { ...disclosure, latched: true };
  }

  #dependencyProjection(): TaskDependencyProjection | undefined {
    const preview = this.#host.preview();
    if (preview !== undefined) return preview.dependencies;
    const task = this.#host.dependencyTask();
    return task === undefined ? undefined : this.#queries?.dependencies(taskNodeRef(task));
  }

  updateBadge(): void {
    const badge = this.#host.root().querySelector<HTMLElement>('.abyss-dep-badge');
    const projection = this.#dependencyProjection();
    if (badge === null || projection === undefined) return;
    const body =
      badge.querySelector<HTMLButtonElement>('.abyss-dep-badge-body') ??
      this.#createDependencyBadgeBody(badge);
    const counts = dependencyCountPresentation(projection);
    body.setAttribute('aria-label', counts.ariaLabel);
    body.setAttribute('aria-expanded', String(this.#search !== undefined));
    updateDependencyBadgeCounts(body, counts);
    this.#updateDependencyBadgeAdd(badge, projection);
  }

  #createDependencyBadgeBody(badge: HTMLElement): HTMLButtonElement {
    const body = badge.createEl('button', {
      cls: 'abyss-dep-badge-body',
      attr: { type: 'button', 'aria-haspopup': 'dialog' },
    });
    body.createSpan({ cls: 'abyss-dep-lock', text: '🔒', attr: { 'aria-hidden': 'true' } });
    for (const [name, direction] of [
      ['count-blocked-by', 'blocked-by'],
      ['divider', undefined],
      ['count-blocks', 'blocks'],
    ] as const)
      body.createSpan({
        cls: `abyss-dep-${name}`,
        attr: {
          'aria-hidden': 'true',
          ...(direction !== undefined && { 'data-dependency-count': direction }),
        },
      });
    body.addEventListener('click', () => {
      this.showSearch();
    });
    return body;
  }

  #updateDependencyBadgeAdd(badge: HTMLElement, projection: TaskDependencyProjection): void {
    const plus = badge.querySelector('.abyss-dep-badge-add');
    const sectionsExist =
      this.#dependencySectionsDisclosed() ||
      projection.blockedBy.length > 0 ||
      projection.blocks.length > 0;
    if (sectionsExist) plus?.remove();
    else if (plus === null) {
      const add = badge.createEl('button', {
        cls: 'abyss-dep-badge-add',
        attr: { type: 'button', 'aria-label': uiText('blockedBy') },
      });
      if (this.#host.root().hasClass('abyss-inspector')) setIcon(add, 'chevron-right');
      else {
        add.setText('+');
        add.setAttribute('aria-label', uiText('addDependencySections'));
      }
      add.addEventListener('click', () => {
        this.#search?.close(false);
        this.#latchDependencyDisclosure();
        this.refresh();
        this.#host.openBlockers();
        this.#host.root().querySelector<HTMLButtonElement>('.abyss-dep-add')?.focus();
      });
    }
  }

  revealTabs(): void {
    if (this.#disclosure === undefined || this.#disclosure.latched) return;
    this.#latchDependencyDisclosure();
    this.refresh();
  }
  bindTabDrop(tab: HTMLElement, direction: DependencyDirection): void {
    this.#bindDependencyDrop(tab, direction);
  }
  renderSections(): void {
    this.#renderedSections = undefined;
    const inputs = this.#sectionInputs();
    if (inputs !== undefined) this.#renderSections(inputs);
  }

  #referenceKey(target: TaskNodeRef): readonly unknown[] {
    return target.type === 'task'
      ? ['task', target.ref.filePath, target.ref.line, target.ref.revision]
      : [
          'subtask',
          this.#referenceKey(target.ref.parent),
          target.ref.relativeLine,
          target.ref.originalBlock,
        ];
  }

  #relationKey(relation: TaskDependencyRelation): readonly unknown[] {
    if (relation.type === 'unavailable')
      return [relation.type, relation.dependencyId, relation.reason];
    if (relation.type === 'ambiguous')
      return [
        relation.type,
        relation.dependencyId,
        relation.state,
        relation.candidates.map((candidate) => this.#referenceKey(candidate.target)),
      ];
    const task = relation.task.node;
    return [
      relation.type,
      relation.dependencyId,
      relation.state,
      this.#referenceKey(relation.task.target),
      task.title,
      task.status,
      task.statusSymbol,
      task.priority,
    ];
  }

  #showSections(projection: TaskDependencyProjection, preview: boolean): boolean {
    const linked = projection.blockedBy.length > 0 || projection.blocks.length > 0;
    if (preview) return linked;
    if (linked) this.#latchDependencyDisclosure();
    return this.#dependencySectionsDisclosed();
  }

  #sectionInputs(): DependencySectionInputs | undefined {
    const preview = this.#host.preview();
    const task = preview?.task ?? this.#host.dependencyTask();
    if (task === undefined) return undefined;
    const current = taskNodeRef(task);
    const projection = preview?.dependencies ?? this.#queries?.dependencies(current);
    if (projection === undefined) return undefined;
    const disclosed = this.#showSections(projection, preview !== undefined);
    const directions = (['blocked-by', 'blocks'] as const).filter(
      (direction) =>
        disclosed ||
        (direction === 'blocked-by' ? projection.blockedBy : projection.blocks).length > 0,
    );
    const key = JSON.stringify([
      this.#referenceKey(current),
      directions,
      ['blocked-by', projection.blockedBy.map((relation) => this.#relationKey(relation))],
      ['blocks', projection.blocks.map((relation) => this.#relationKey(relation))],
      this.#statusRegistry
        .all()
        .map((definition) => [
          definition.id,
          definition.symbol,
          definition.name,
          definition.type,
          definition.icon,
          definition.core,
        ]),
    ]);
    return { current, projection, directions, key };
  }

  #canReuseSections(inputs: DependencySectionInputs): boolean {
    const rendered = this.#renderedSections;
    const root = this.#host.root();
    if (rendered?.root !== root || !root.isConnected || rendered.key !== inputs.key) return false;
    const current = [...root.querySelectorAll('.abyss-dep-section')];
    return (
      rendered.sections.length === inputs.directions.length &&
      current.length === rendered.sections.length &&
      rendered.sections.every(
        (section, index) =>
          section.isConnected &&
          section.parentElement === root &&
          current[index] === section &&
          section.dataset['dependencyDirection'] === inputs.directions[index],
      )
    );
  }

  #renderSections(inputs: DependencySectionInputs): void {
    const sections = inputs.directions.map((direction) =>
      this.#renderDependencySection(
        direction,
        direction === 'blocked-by' ? inputs.projection.blockedBy : inputs.projection.blocks,
        inputs.current,
      ),
    );
    this.#renderedSections = { root: this.#host.root(), key: inputs.key, sections };
  }

  #dependencySectionsDisclosed(): boolean {
    return (
      this.#disclosure?.latched === true ||
      this.#state.get('draggingTaskNode')?.source === 'center-card'
    );
  }

  #renderDependencySection(
    direction: DependencyDirection,
    relations: readonly TaskDependencyRelation[],
    current: TaskNodeRef,
  ): HTMLElement {
    const { section, list } = inspectorDependencySection(this.#host.root(), direction);
    this.#bindDependencyDrop(section, direction);
    for (const relation of relations) this.#renderDependencyRow(list, relation, direction, current);
    const toolbar = this.#host.root().hasClass('abyss-inspector');
    const add = section.createEl('button', {
      cls: toolbar
        ? 'clickable-icon abyss-inspector-add abyss-dep-add'
        : 'abyss-subtask-add-row abyss-dep-add',
      attr: {
        type: 'button',
        'aria-label': uiText('addDependencyValue', { value: dependencyDirectionLabel(direction) }),
        'aria-haspopup': 'dialog',
      },
    });
    if (toolbar) setIcon(add, 'plus');
    else {
      add.createSpan({ cls: 'abyss-subtask-add-icon', text: '+' });
      add.createSpan({ cls: 'abyss-subtask-add-label', text: uiText('addDependency') });
    }
    add.addEventListener('click', () => {
      this.showSearch(direction);
    });
    const subtasks = this.#host.root().querySelector('.abyss-subtask-section');
    if (subtasks !== null) this.#host.root().insertBefore(section, subtasks);
    return section;
  }

  #dependencyDropCommand(
    direction: DependencyDirection,
  ): Extract<TaskCommand, { type: 'add-dependency' | 'reverse-dependency' }> | undefined {
    const payload = this.#state.get('draggingTaskNode');
    const current = this.#host.dependencyTask();
    if (payload === null || current === undefined) return undefined;
    if (payload.source === 'inspector-relation') {
      const { relation } = payload;
      if (
        relation.direction === direction ||
        !sameTaskNodeRef(
          taskNodeRef(current),
          relation.direction === 'blocked-by' ? relation.dependent : relation.blocker,
        )
      )
        return undefined;
      return {
        type: 'reverse-dependency',
        blocker: relation.blocker,
        dependent: relation.dependent,
        dependencyId: relation.dependencyId,
      };
    }
    return {
      type: 'add-dependency',
      blocker: direction === 'blocked-by' ? payload.task.target : taskNodeRef(current),
      dependent: direction === 'blocked-by' ? taskNodeRef(current) : payload.task.target,
    };
  }

  #dependencyDropAllowed(
    command: Extract<TaskCommand, { type: 'add-dependency' | 'reverse-dependency' }> | undefined,
  ): boolean {
    if (command === undefined) return false;
    return (
      (command.type === 'reverse-dependency'
        ? this.#queries?.dependencyEligibility(command.dependent, command.blocker, {
            without: command,
          })
        : this.#queries?.dependencyEligibility(command.blocker, command.dependent)
      )?.type === 'allowed'
    );
  }

  clearDropClasses(): void {
    this.#host
      .root()
      .querySelectorAll(
        '.abyss-dep-section, [data-inspector-tab="blocks"], [data-inspector-tab="blocked-by"]',
      )
      .forEach((section) => {
        section.removeClass('is-drop-target', 'is-drop-disabled');
      });
  }

  #bindDependencyDrop(section: HTMLElement, direction: DependencyDirection): void {
    let checked: TaskNodeDragPayload | null = null;
    let checkedGeneration = -1;
    let allowed = false;
    const preview = (event: DragEvent): void => {
      this.clearDropClasses();
      const command = this.#dependencyDropCommand(direction);
      if (command === undefined || this.#queries === undefined) return;
      const payload = this.#state.get('draggingTaskNode');
      if (checked !== payload || checkedGeneration !== this.#dependencyPreviewGeneration) {
        checked = payload;
        checkedGeneration = this.#dependencyPreviewGeneration;
        allowed = this.#dependencyDropAllowed(command);
      }
      section.addClass(allowed ? 'is-drop-target' : 'is-drop-disabled');
      if (allowed) event.preventDefault();
    };
    section.addEventListener('dragenter', preview);
    section.addEventListener('dragover', preview);
    section.addEventListener('dragleave', (event) => {
      if (!section.contains(event.relatedTarget as Node | null))
        section.removeClass('is-drop-target', 'is-drop-disabled');
    });
    section.addEventListener('drop', (event) => {
      const command = this.#dependencyDropCommand(direction);
      this.clearDropClasses();
      if (command !== undefined && this.#dependencyDropAllowed(command)) {
        event.preventDefault();
        event.stopPropagation();
        runAsyncAction(this.#commitDependencyDrop(command), uiText('couldNotUpdateDependency'));
      }
      if (this.#state.get('draggingTaskNode') !== null) this.#state.set('draggingTaskNode', null);
    });
  }

  async #commitDependencyDrop(
    command: Extract<TaskCommand, { type: 'add-dependency' | 'reverse-dependency' }>,
  ): Promise<void> {
    const selection = this.#state.get('taskStack');
    const committed = await this.#commands.executeDependencyCommand(command);
    if (!committed || !this.#host.mounted()) return;
    const submitted = this.#host.dependencyTask(selection);
    const current = this.#host.dependencyTask();
    if (
      submitted === undefined ||
      current === undefined ||
      !sameTaskNodeRef(taskNodeRef(submitted), taskNodeRef(current))
    )
      return;
    this.refresh();
  }

  #renderDependencyRow(
    container: HTMLElement,
    relation: TaskDependencyRelation,
    direction: DependencyDirection,
    current: TaskNodeRef,
  ): void {
    const presentation = dependencyRelationPresentation(relation);
    const row = inspectorDependencyRow(container, presentation.state, presentation.unavailable);
    if (relation.type === 'resolved') {
      this.#bindRelationDrag(row, relation, direction, current);
      renderStatusMarker(row, {
        task: relation.task.node,
        registry: this.#statusRegistry,
        interactive: 'menu',
        onLeftClick: () => {},
        onContextMenu: (event) => {
          this.#surfaces.openDependencyStatusMenu(event, relation.task.node);
        },
      });
      row.addEventListener('click', (event) => {
        event.stopPropagation();
        const previous = this.#state.get('taskStack');
        this.#state.openInspectorDependency(relation.task);
        if (this.#state.get('taskStack') !== previous)
          this.#host.root().querySelector<HTMLElement>('.abyss-inspector-back')?.focus();
      });
    }
    inspectorDependencyTitle(row, presentation, relation.type === 'resolved' ? 'button' : 'span');
    if (presentation.unavailable)
      row.createSpan({
        cls: 'abyss-dep-id',
        text: relation.dependencyId,
        attr: { 'aria-label': relation.dependencyId },
      });
    const dependent =
      direction === 'blocks' && relation.type === 'resolved' ? relation.task.target : current;
    renderRowRemove(
      row,
      'abyss-dep-remove',
      {
        label: presentation.removeLabel,
        title: presentation.removeLabel,
        failure: uiText('couldNotRemoveDependency'),
      },
      () =>
        this.#commands.executeDependencyCommand(
          {
            type: 'remove-dependency',
            dependent,
            dependencyId: relation.dependencyId,
          },
          {
            list: `[data-dependency-direction="${direction}"] .abyss-subtask-list`,
            index: [...container.querySelectorAll('.abyss-dep-row')].indexOf(row),
            title: relation.type === 'resolved' ? presentation.title : relation.dependencyId,
          },
        ),
    );
  }

  #bindRelationDrag(
    row: HTMLElement,
    relation: Extract<TaskDependencyRelation, { type: 'resolved' }>,
    direction: DependencyDirection,
    current: TaskNodeRef,
  ): void {
    row.draggable = true;
    row.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      this.#host.finishTaskDrag();
      row.addClass('is-dragging');
      this.#host.setTaskDragCleanup(
        startTaskNodeDrag(this.#state, this.#host.root(), row, {
          payload: {
            source: 'inspector-relation',
            task: relation.task,
            relation: {
              direction,
              dependencyId: relation.dependencyId,
              blocker: direction === 'blocked-by' ? relation.task.target : current,
              dependent: direction === 'blocked-by' ? current : relation.task.target,
            },
          },
          onEnd: () => {
            row.removeClass('is-dragging');
          },
        }),
      );
    });
  }

  refresh(): void {
    this.#dependencyPreviewGeneration += 1;
    this.#host.detachUndo();
    this.#surfaces.refreshStatusMarkers((task) => this.#host.isBlocked(task));
    this.updateBadge();
    this.#host.refreshTimeBadge();
    const inputs = this.#sectionInputs();
    if (inputs === undefined || !this.#canReuseSections(inputs)) {
      this.#surfaces.closeDependencyStatusMenu();
      this.#renderedSections = undefined;
      this.#host
        .root()
        .querySelectorAll('.abyss-dep-section')
        .forEach((section) => {
          section.remove();
        });
      if (inputs !== undefined) this.#renderSections(inputs);
    }
    this.clearDropClasses();
    this.#search?.refresh();
    this.#host.renderUndo();
    this.#host.refreshTabs();
    this.#positionDependencySearch();
  }

  showSearch(direction?: DependencyDirection): void {
    this.#surfaces.clearPopovers();
    const provider = this.#provider,
      search = this.#searchApi;
    if (provider === undefined || search === undefined) return;
    this.#searchAnchor =
      direction === undefined
        ? '.abyss-dep-badge-body'
        : `.abyss-inspector-tools[data-tab="${direction}"] .abyss-dep-add, [data-dependency-direction="${direction}"] .abyss-dep-add`;
    const root = this.#host.root();
    root.addClass('is-picking-dependency');
    this.#search = mountDependencySearch(root, {
      direction: direction ?? 'blocked-by',
      canChangeDirection: direction === undefined,
      provider,
      search,
      current: () => {
        const current = this.#host.dependencyTask();
        return this.#host.mounted() && current !== undefined ? taskNodeRef(current) : undefined;
      },
      selectExisting: async (option, chosen) => {
        const current = this.#host.dependencyTask();
        if (current === undefined)
          return { type: 'validation-error', message: uiText('theCurrentTaskIsNoLongerAvailable') };
        const eligibility =
          chosen === 'blocked-by'
            ? this.#queries?.dependencyEligibility(option.task.target, taskNodeRef(current))
            : this.#queries?.dependencyEligibility(taskNodeRef(current), option.task.target);
        if (eligibility?.type !== 'allowed')
          return { type: 'validation-error', message: uiText('taskChangedSelectAgainOrEditText') };
        const committed = await this.#commands.executeDependencyCommand({
          type: 'add-dependency',
          blocker: chosen === 'blocked-by' ? option.task.target : taskNodeRef(current),
          dependent: chosen === 'blocked-by' ? taskNodeRef(current) : option.task.target,
        });
        return { type: committed ? 'committed' : 'failed' };
      },
      createNew: (text, chosen) => this.#commands.createDependencySubtask(text, chosen),
      onClose: (restoreFocus) => {
        root.removeClass('is-picking-dependency');
        const surface = this.#search?.element;
        if (surface !== undefined) this.#surfaces.releasePlacement(surface);
        this.#search = undefined;
        this.updateBadge();
        if (restoreFocus) focusWithoutScroll(this.#dependencyAnchor());
      },
      ownership: this.#interactionOwnership,
      localSearchScope: this.#localSearchScope,
      position: (element) => {
        this.#positionDependencySearch(element);
      },
    });
    this.updateBadge();
  }

  #dependencyAnchor(): HTMLElement | null {
    return (
      this.#host.root().querySelector<HTMLElement>(this.#searchAnchor) ??
      this.#host.root().querySelector<HTMLElement>('.abyss-dep-badge-body')
    );
  }

  #positionDependencySearch(element = this.#search?.element, focused?: HTMLElement | null): void {
    if (element === undefined) return;
    const anchor = this.#dependencyAnchor();
    if (anchor !== null) this.#surfaces.positionAnchoredSurface(element, anchor, 'below-start');
    if (focused != null) {
      focusWithoutScroll(
        element.contains(focused) && !focused.matches(':disabled,[hidden]')
          ? focused
          : element.querySelector<HTMLElement>('input'),
      );
    }
  }
}
