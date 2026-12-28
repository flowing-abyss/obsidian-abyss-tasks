import { runAsyncAction } from '../ui/runAsyncAction';

/** The inspector and index converge synchronously. A visible entry gets a paint
 * opportunity before the other two panels read the latest query results. */
export class PanelQueryRefresh {
  #cancel: (() => void) | undefined;
  constructor(private readonly refresh: () => void) {}
  request(doc: Document, preview: boolean): void {
    const owner = doc.defaultView;
    if (!preview || owner === null || doc.visibilityState !== 'visible') {
      this.cancel();
      this.refresh();
      return;
    }
    if (this.#cancel !== undefined) return;
    const run = (): void => {
      this.cancel();
      runAsyncAction(Promise.resolve().then(this.refresh));
    };
    let timer = owner.setTimeout(run, 64);
    const frame = owner.requestAnimationFrame(() => {
      owner.clearTimeout(timer);
      timer = owner.setTimeout(run, 0);
    });
    this.#cancel = () => {
      owner.cancelAnimationFrame(frame);
      owner.clearTimeout(timer);
    };
  }
  flush(): void {
    if (this.#cancel === undefined) return;
    this.cancel();
    this.refresh();
  }
  cancel(): void {
    this.#cancel?.();
    this.#cancel = undefined;
  }
}
