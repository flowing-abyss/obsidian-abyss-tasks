import { isolateHistory } from '@codemirror/commands';
import type { EditorState, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { MarkdownView, type App, type TFile } from 'obsidian';
import {
  taskNodeSourceLine,
  taskTreeNodes,
  type TaskNodeSnapshot,
  type TaskSnapshot,
} from '../../tasks';

export interface NoteSource {
  readonly roots: readonly TaskSnapshot[];
  readonly content: string;
}

export interface NoteHit {
  readonly owner?: MarkdownView;
  readonly file: TFile;
  readonly line: number;
  readonly content: string;
  readonly current: () => boolean;
  readonly save?: (valid: () => boolean) => Promise<void>;
  readonly write?: (next: string) => Promise<void>;
}

export function noteNodeAt(
  roots: readonly TaskSnapshot[],
  line: number,
): TaskNodeSnapshot | undefined {
  let lo = 0;
  let hi = roots.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const root = roots[mid];
    if ((root?.ref.line ?? Infinity) <= line) lo = mid + 1;
    else hi = mid;
  }
  const root = roots[lo - 1];
  if (root === undefined) return undefined;
  return nodeInRoot(root, line);
}

function nodeInRoot(root: TaskSnapshot, line: number): TaskNodeSnapshot | undefined {
  for (const entry of taskTreeNodes(root)) {
    const at = taskNodeSourceLine(entry.target);
    if (at === line) return entry;
    if (at > line) break;
  }
  return undefined;
}

export function editorChange(
  before: string,
  after: string,
): { from: number; to: number; insert: string } {
  const size = Math.min(before.length, after.length);
  let from = 0;
  while (from < size && before[from] === after[from]) from++;
  let tail = 0;
  while (tail < size - from && before[before.length - tail - 1] === after[after.length - tail - 1])
    tail++;
  return { from, to: before.length - tail, insert: after.slice(from, after.length - tail) };
}

class EditorNote {
  constructor(private readonly host: MarkdownView) {}
  async save(): Promise<void> {
    await this.host.save();
  }
}

export function editableNote(state: EditorState): boolean {
  return !state.readOnly && state.facet(EditorView.editable);
}

export function editorHit(
  view: EditorView,
  host: MarkdownView,
  file: TFile,
  { line, draftBase }: { line: number; draftBase?: Text | undefined },
): NoteHit {
  const owner = new EditorNote(host);
  const doc = view.state.doc;
  const path = file.path;
  const current = (): boolean =>
    view.dom.isConnected &&
    editableNote(view.state) &&
    host.getMode() === 'source' &&
    host.file === file &&
    file.path === path &&
    view.state.doc === doc;
  // Opening a checkbox menu needs only the marker. Materialize the immutable
  // snapshot once if the user actually chooses an action.
  let text: string | undefined;
  const content = (): string => (text ??= doc.toString());
  return {
    owner: host,
    file,
    line,
    get content() {
      return content();
    },
    current,
    save: async (valid) => {
      // A stale index alone is not proof of an unsaved local edit. Only flush
      // when the original document still matches the file after the read.
      if (draftBase === undefined) return;
      const saved = await host.app.vault.read(file);
      if (plainText(saved) === draftBase.toString() && current() && valid()) await owner.save();
    },
    write: async (next) => {
      if (!current()) throw new Error('Editor changed before applying task');
      view.dispatch({
        changes: editorChange(content(), plainText(next)),
        annotations: isolateHistory.of('full'),
        userEvent: 'input.abyss.checkbox',
      });
      await owner.save();
    },
  };
}

export function plainText(text: string): string {
  return text.replaceAll('\r\n', '\n');
}

export function buffersMatch(app: App, hit: NoteHit): boolean {
  return app.workspace.getLeavesOfType('markdown').every(
    ({ view }) =>
      !(view instanceof MarkdownView) ||
      // The owner already checks its immutable CodeMirror document by identity.
      view === hit.owner ||
      view.file !== hit.file ||
      view.getMode() !== 'source' ||
      plainText(view.editor.getValue()) === hit.content,
  );
}
