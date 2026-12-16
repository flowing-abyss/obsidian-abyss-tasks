import { Notice } from 'obsidian';
import { uiText } from '../languages/messages';
import { TaskSearchError } from '../tasks';
const changedMessage = (): string => uiText('taskChangedSearchAgain');
/** Surface-owned request identity and a single failure episode; no service ownership. */
export class SearchStatus {
  #request = 0;
  #failed = false;
  #nonempty = false;
  #query = '';
  #changed = false;
  readonly #text: HTMLElement;
  constructor(
    private readonly root: HTMLElement,
    host: HTMLElement,
    private readonly onError?: (message: string) => void,
  ) {
    this.#text = host.createDiv({
      cls: 'abyss-search-status abyss-sr-only',
      attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    root.dataset['searchPhase'] = 'idle';
    root.setAttribute('aria-busy', 'false');
  }
  pending(request: number, query: string): void {
    this.#changed = this.#changed && this.#query === query;
    this.#query = query;
    this.#request = request;
    this.#nonempty = query.trim() !== '';
    this.root.dataset['searchRequest'] = String(request);
    this.root.dataset['searchPhase'] = 'pending';
    this.root.setAttribute('aria-busy', 'true');
    this.#text.setText(this.#changed ? changedMessage() : uiText('searching'));
  }
  cancel(request: number): void {
    if (request !== this.#request) return;
    this.#changed = false;
    this.root.dataset['searchPhase'] = 'idle';
    this.root.setAttribute('aria-busy', 'false');
    this.#text.empty();
  }
  complete(request: number, generation: number): void {
    if (request !== this.#request) return;
    this.#changed = false;
    this.root.dataset['searchGeneration'] = String(generation);
    this.root.dataset['searchPhase'] = 'complete';
    this.root.setAttribute('aria-busy', 'false');
    this.#text.setText(uiText('searchComplete'));
    if (this.#nonempty) this.#failed = false;
  }
  fail(request: number, error: unknown): void {
    if (request !== this.#request) return;
    if (error instanceof TaskSearchError && (error.code === 'aborted' || error.code === 'stale'))
      return;
    const invalid =
      error instanceof TaskSearchError &&
      (error.code === 'invalid-query' || error.code === 'invalid-request');
    const message = invalid
      ? uiText('searchSupportsUpTo2048Characters')
      : uiText('couldNotLoadTaskResultsTryAgain');
    this.#changed = false;
    this.root.dataset['searchPhase'] = 'error';
    this.root.setAttribute('aria-busy', 'false');
    this.#showError(message);
    if (!invalid && !this.#failed) {
      this.#failed = true;
      new Notice(message);
    }
  }
  #showError(message: string): void {
    this.#text.setText(message);
    this.onError?.(message);
  }
  announceChanged(request: number): void {
    if (request !== this.#request) return;
    this.#changed = true;
    this.#text.setText(changedMessage());
  }
  dispose(): void {
    this.#request++;
    this.root.dataset['searchPhase'] = 'idle';
    this.root.setAttribute('aria-busy', 'false');
    this.#text.remove();
  }
}
