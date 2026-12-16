import { uiText } from '../../languages/messages';
import { matchesTaskNodeText } from '../../task-lists/TaskListSelector';
import type { CanvasGraph } from './canvasProjection';

/** Search operates on the projected graph, including cards outside the mounted window. */
export class CanvasSearch {
  readonly #matches = new Set<string>();
  readonly #counter: HTMLButtonElement;
  #current: string | undefined;
  #query = '';
  constructor(
    readonly input: HTMLInputElement,
    private readonly stage: HTMLElement,
    signal: AbortSignal,
    private readonly reveal: (key: string) => void,
  ) {
    const counter = input.ownerDocument.createElement('button');
    counter.type = 'button';
    counter.className = 'clickable-icon abyss-canvas-matches';
    counter.setAttribute('aria-label', uiText('nextMatch'));
    this.#counter = counter;
    counter.addEventListener(
      'click',
      () => {
        this.#next(false);
      },
      { signal },
    );
    input.addEventListener(
      'keydown',
      (event) => {
        if (event.isComposing || event.key !== 'Enter' || this.#matches.size === 0) return;
        event.preventDefault();
        event.stopPropagation();
        this.#next(event.shiftKey);
      },
      { signal },
    );
  }
  update(nodes: CanvasGraph['nodes'], graph: Iterable<string>, tray: readonly string[]): void {
    const query = this.input.value.trim().toLowerCase();
    this.#matches.clear();
    if (query !== this.#query) this.#current = undefined;
    this.#query = query;
    if (query === '') {
      this.#counter.remove();
      return;
    }
    // Keep the search field and compact toolbar at their original width.
    if (this.#counter.parentElement === null) this.stage.append(this.#counter);
    this.#collect(graph, nodes, query);
    this.#collect(tray, nodes, query);
    this.#counter.disabled = this.#matches.size === 0;
    const index = this.#current === undefined ? -1 : [...this.#matches].indexOf(this.#current);
    if (index < 0) this.#current = undefined;
    this.#counter.setText(
      index < 0 ? String(this.#matches.size) : `${index + 1}/${this.#matches.size}`,
    );
  }
  #collect(keys: Iterable<string>, nodes: CanvasGraph['nodes'], query: string): void {
    for (const key of keys) {
      const node = nodes.get(key);
      if (node !== undefined && matchesTaskNodeText(node, query)) this.#matches.add(key);
    }
  }
  matches(key: string): boolean {
    return this.#matches.has(key);
  }
  highlight(box: HTMLElement, key: string): void {
    box.toggleClass('is-match', this.matches(key));
    box.toggleClass('is-search-revealed', key === this.#current);
  }
  #next(reverse: boolean): void {
    const keys = [...this.#matches];
    if (keys.length === 0) return;
    const initial = reverse ? 0 : -1;
    const start = this.#current === undefined ? initial : keys.indexOf(this.#current);
    const index = (start + (reverse ? -1 : 1) + keys.length) % keys.length;
    const key = keys[index];
    if (key === undefined) return;
    this.#current = key;
    this.reveal(key);
    this.#counter.setText(`${index + 1}/${keys.length}`);
  }
}
