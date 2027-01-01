import type { MarkdownView } from 'obsidian';
import { frames, waitFor } from './native-helpers.ts';
import type { Measure } from './native-scenarios.ts';
import type { Host, NativeOptions } from './native-types.ts';

export async function editorScenarios(
  host: Host,
  options: NativeOptions,
  measure: Measure,
): Promise<void> {
  for (const size of ['short', 'dense'] as const) {
    const path =
      options.fixtureFolder + (size === 'short' ? '/inbox.md' : '/projects/Project-000.md');
    const file = host.vault.getFileByPath(path);
    if (file === null) throw new Error('Missing editor fixture');
    const original = await host.vault.read(file);
    const leaf = host.workspace.getLeaf('tab');
    try {
      await measure(`editor.${size}.open`, async () => {
        await leaf.openFile(file, { active: true, state: { mode: 'source', source: false } });
        await waitFor(() => leaf.view.containerEl.querySelector('.cm-content'), 'Markdown editor');
        await frames();
        if ((leaf.view as MarkdownView).editor.getValue() !== original)
          throw new Error('Wrong note contents');
        return { characters: original.length };
      });
      const view = leaf.view as MarkdownView;
      await typeInNote(view, size, measure, original);
      await view.save();
      if ((await host.vault.read(file)) !== original)
        throw new Error('Editor saved changed fixture');
      if (size === 'dense') await scrollDense(view, measure);
    } finally {
      leaf.detach();
    }
  }
}

async function firstStatusChange(
  view: MarkdownView,
  measure: Measure,
  original: string,
): Promise<void> {
  const { editor, containerEl } = view;
  const doc = containerEl.ownerDocument;
  const win = doc.defaultView;
  if (win === null) throw new Error('Missing editor window');
  const task = 'First status change';
  try {
    editor.setValue(`${original}- [x] ${task}`);
    editor.setCursor(1, 8);
    await view.save();
    const marker = await waitFor(
      () =>
        containerEl.querySelector<HTMLElement>('.cm-content .abyss-note-checkbox [role=checkbox]'),
      'new task checkbox',
    );
    await frames();
    marker.dispatchEvent(
      new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
    );
    const todo = await waitFor(
      () =>
        doc
          .querySelector('.abyss-status-popover [data-status-type="todo"]')
          ?.closest<HTMLElement>('.abyss-status-popover-row'),
      'open task status',
    );
    await measure('editor.short.status', async () => {
      todo.click();
      await waitFor(() => editor.getLine(1) === `- [ ] ${task}`, 'first task status change');
      await frames();
      return { edits: 1 };
    });
  } finally {
    editor.setValue(original);
    await view.save();
  }
}

async function scrollDense(view: MarkdownView, measure: Measure): Promise<void> {
  await measure('editor.dense.scroll', async () => {
    const scroller = await waitFor(
      () => view.containerEl.querySelector<HTMLElement>('.cm-scroller'),
      'live scroller',
    );
    const before = scroller.scrollTop;
    for (let i = 1; i <= 8; i++) {
      scroller.scrollTop = before + 400 * i;
      await frames();
    }
    if (scroller.scrollTop === before || scroller.querySelector('.cm-line') === null)
      throw new Error('Editor did not scroll');
    return { steps: 8 };
  });
}

async function typeInNote(
  view: MarkdownView,
  size: 'short' | 'dense',
  measure: Measure,
  original: string,
): Promise<void> {
  const editor = view.editor;
  const start = { line: size === 'short' ? 1 : 10, ch: 0 };
  const parts = ['Meeting notes\n', '- [ ] Call', ' tomorrow', ' at 10:00'];
  await measure(`editor.${size}.type`, async () => {
    editor.setCursor(start);
    editor.focus();
    for (const part of parts) {
      editor.replaceSelection(part);
      await frames();
    }
    if (editor.getLine(start.line + 1) !== parts.slice(1).join(''))
      throw new Error('Editor lost task input');
    return { edits: parts.length };
  });
  // Allow idle recognition and native decorations to run outside the typing span.
  await new Promise((resolve) => window.setTimeout(resolve, 350));
  editor.replaceRange('', start, editor.getCursor());
  await frames();
  if (editor.getValue() !== original) throw new Error('Editor restoration mismatch');
  if (size === 'short') await firstStatusChange(view, measure, original);
}
