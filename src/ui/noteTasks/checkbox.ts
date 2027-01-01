import { renderStatusMarker } from '../StatusMarker';
import type { StatusMenuOpts } from '../statusMenu';
import type { NoteActions } from './actions';
import type { NoteHit } from './target';

export function noteCheckbox(
  owner: HTMLElement,
  actions: NoteActions,
  { task, blocked }: { task: StatusMenuOpts['task']; blocked: boolean },
  resolve: (root: HTMLElement) => NoteHit | undefined,
): HTMLElement {
  const root = owner.ownerDocument
    .adoptNode(createFragment())
    .createSpan({ cls: 'abyss-note-checkbox' });
  const invoke = (event?: MouseEvent): void => {
    if (!root.isConnected) return;
    const hit = resolve(root);
    if (hit === undefined) return;
    if (event === undefined) actions.act(hit, 'toggle');
    else actions.menu(hit, event, task);
  };
  renderStatusMarker(root, {
    tooltip: false,
    task,
    registry: actions.options.registry,
    completionBlocked: blocked,
    onLeftClick: invoke,
    // A visible dependency marker may predate the last edit. Check the exact
    // target through the same command as keyboard activation.
    onBlockedClick: invoke,
    onContextMenu: invoke,
  });
  return root;
}
