import type { AppState, TaskNodeDragPayload } from '../app/AppState';
import { HOLD_SLOP_PX } from './touchDragActivation';

// Android sends contextmenu immediately after dragstart. A stationary hold still opens the menu.
function deferTouchMenu(source: HTMLElement): (end?: DragEvent) => void {
  const document = source.ownerDocument;
  const win = document.defaultView;
  let pending: MouseEvent | undefined;
  const move = (event: DragEvent): void => {
    // WebView first enters the document at (0, 0), even for a motionless hold.
    if (event.clientX === 0 && event.clientY === 0) return;
    if (
      pending !== undefined &&
      Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY) > HOLD_SLOP_PX
    )
      pending = undefined;
  };
  const hold = (event: MouseEvent): void => {
    if (!('pointerType' in event) || event.pointerType !== 'touch') return;
    event.preventDefault();
    event.stopPropagation();
    pending = event;
    document.addEventListener('dragenter', move, true);
    document.addEventListener('dragover', move, true);
  };
  source.addEventListener('contextmenu', hold, true);
  return (end) => {
    source.removeEventListener('contextmenu', hold, true);
    document.removeEventListener('dragenter', move, true);
    document.removeEventListener('dragover', move, true);
    if (win === null || pending === undefined || end === undefined) return;
    const target = pending.target;
    if (!(target instanceof win.Element) || !target.isConnected || !source.contains(target)) return;
    if (end.type === 'dragend' || (end.target instanceof win.Node && source.contains(end.target)))
      target.dispatchEvent(new win.MouseEvent('contextmenu', pending));
  };
}

/** The native source owns cleanup; AppState is the sole cross-panel payload. */
export function startTaskNodeDrag(
  state: AppState,
  container: HTMLElement,
  source: HTMLElement,
  {
    payload,
    onEnd,
  }: {
    readonly payload: TaskNodeDragPayload;
    readonly onEnd: () => void;
  },
): () => void {
  const document = source.ownerDocument;
  const OwnerMutationObserver = document.defaultView?.MutationObserver;
  if (OwnerMutationObserver === undefined) {
    onEnd();
    return () => {};
  }
  state.set('draggingTaskNode', payload);
  const published = state.get('draggingTaskNode');
  const wasConnected = container.isConnected;
  let ended = false;
  const releaseMenu = deferTouchMenu(source);
  const finish = (event?: DragEvent): void => {
    if (ended) return;
    ended = true;
    observer.disconnect();
    off();
    source.removeEventListener('dragend', finish);
    document.removeEventListener('drop', finish);
    document.removeEventListener('keydown', cancel, true);
    onEnd();
    if (state.get('draggingTaskNode') === published) state.set('draggingTaskNode', null);
    releaseMenu(event);
  };
  const cancel = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    // Native cancellation consumes Escape, preserving an explicit add disclosure beneath it.
    event.preventDefault();
    event.stopPropagation();
    finish();
  };
  const observer = new OwnerMutationObserver(() => {
    if (!container.contains(source) || (wasConnected && !source.isConnected)) finish();
  });
  const off = state.on('draggingTaskNode', (current) => {
    if (current !== published) finish();
  });
  observer.observe(document, { childList: true, subtree: true });
  if (!container.isConnected) observer.observe(container, { childList: true, subtree: true });
  source.addEventListener('dragend', finish);
  document.addEventListener('drop', finish);
  document.addEventListener('keydown', cancel, true);
  return finish;
}
