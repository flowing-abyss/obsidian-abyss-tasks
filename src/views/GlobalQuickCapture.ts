import { MarkdownView, type WorkspaceLeaf } from 'obsidian';
import { uiText } from '../languages/messages';
import { noInteractionOwnership } from '../ui/interactionOwnership';
import { runAsyncAction } from '../ui/runAsyncAction';
import type { CaptureContext } from '../ui/taskCapture/CaptureTargetResolver';
import {
  createQuickCapture,
  type QuickCaptureCommandServices,
  type QuickCaptureServices,
} from '../ui/taskCapture/createQuickCapture';
import {
  type QuickCaptureCoordinator,
  reportQuickCaptureFailure,
} from '../ui/taskCapture/QuickCaptureCoordinator';
import { PANEL_VIEW_TYPE, PanelView } from './PanelView';

/** One ordinary draft per invoking window. A panel supplies context without acquiring focus. */
export class GlobalQuickCapture {
  private readonly captures = new Map<Document, QuickCaptureCoordinator>();
  private readonly recent = new WeakMap<WorkspaceLeaf, number>();
  private sequence = 0;
  private disposed = false;

  constructor(
    private readonly services: QuickCaptureServices,
    private readonly command: QuickCaptureCommandServices,
  ) {}

  remember(leaf: WorkspaceLeaf | null): void {
    if (leaf?.view.getViewType() === PANEL_VIEW_TYPE) this.recent.set(leaf, ++this.sequence);
  }

  open(): void {
    if (this.disposed) return;
    const doc = activeDocument;
    const current = this.captures.get(doc);
    if (current !== undefined) {
      current.openOrFocus();
      return;
    }
    const active = this.services.app.workspace.getActiveViewOfType(PanelView);
    if (active?.containerEl.ownerDocument === doc && active.refocusQuickCapture()) return;
    this.mount(doc);
  }

  private mount(doc: Document): void {
    const host = doc.body.createDiv({
      cls: 'abyss-quick-capture-host abyss-global-quick-capture abyss-scroll-root',
    });
    try {
      const markdown = this.services.app.workspace.getActiveViewOfType(MarkdownView);
      const source = markdown?.containerEl.ownerDocument === doc ? markdown : undefined;
      const selection =
        source?.getMode() === 'source'
          ? source.editor.getSelection().replace(/\r\n?|\n/gu, ' ')
          : '';
      const capture: QuickCaptureCoordinator = createQuickCapture({
        ...this.services,
        host,
        ...(selection.trim() !== '' && { initialDraft: selection }),
        ...(source?.file != null && { preferredFile: source.file }),
        context: () => this.context(doc, capture),
        interactionOwnership: noInteractionOwnership,
        command: {
          ...this.command,
          context: (capture) =>
            JSON.stringify({
              hint: 'Use this capture context for reference only. The user must authorize writes.',
              capture,
            }),
          navigate: (target, revision, intent) =>
            intent === 'reveal' && this.reveal(doc, target, revision),
        },
        onClose: () => {
          host.remove();
          this.captures.delete(doc);
        },
      });
      this.captures.set(doc, capture);
      capture.openOrFocus();
    } catch {
      this.close(doc);
      host.remove();
      reportQuickCaptureFailure();
    }
  }

  close(doc: Document): void {
    this.captures.get(doc)?.destroy();
  }

  refreshTagAppearance(): void {
    for (const capture of this.captures.values()) capture.refreshTagAppearance();
  }

  destroy(): void {
    this.disposed = true;
    for (const capture of this.captures.values()) capture.destroy();
  }

  private panelLeaf(doc: Document): WorkspaceLeaf | undefined {
    const { workspace } = this.services.app;
    const leaves = workspace.getLeavesOfType(PANEL_VIEW_TYPE);
    const active = workspace.getActiveViewOfType(PanelView);
    if (active?.containerEl.ownerDocument === doc && leaves.includes(active.leaf))
      return active.leaf;
    let selected = leaves[0];
    let newest = 0;
    for (const leaf of leaves) {
      const sequence = this.recent.get(leaf);
      if (sequence !== undefined && sequence > newest && leaf.getContainer().doc === doc) {
        newest = sequence;
        selected = leaf;
      }
    }
    return selected;
  }

  private async context(doc: Document, owner: QuickCaptureCoordinator): Promise<CaptureContext> {
    const leaf = this.panelLeaf(doc);
    if (leaf === undefined) return { type: 'list', selection: 'inbox' };
    if (leaf.isDeferred) await leaf.loadIfDeferred();
    if (this.captures.get(doc) !== owner || !(leaf.view instanceof PanelView))
      throw new Error('Panel unavailable');
    return leaf.view.quickCaptureContext();
  }

  private reveal(doc: Document, target: string, revision: string): boolean {
    const leaf = this.panelLeaf(doc);
    if (!(leaf?.view instanceof PanelView) || !leaf.view.revealCommandTask(target, revision))
      return false;
    runAsyncAction(this.services.app.workspace.revealLeaf(leaf), uiText('couldNotRevealTask'));
    return true;
  }
}
