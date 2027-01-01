import type { Plugin } from 'obsidian';
import { NoteActions, type NoteOptions } from './actions';
import { NoteEditors } from './editor';
import { NoteSection } from './reading';

export function registerNoteTasks(plugin: Plugin, options: NoteOptions): () => void {
  const actions = new NoteActions(options, () => {
    refresh(false);
  });
  const editors = new NoteEditors(actions);
  const sections = new Set<NoteSection>();
  plugin.registerEditorExtension(editors.extensions);
  plugin.registerEvent(
    plugin.app.workspace.on('active-leaf-change', () => {
      actions.cancel();
    }),
  );
  plugin.registerEvent(
    plugin.app.workspace.on('editor-menu', (menu, editor) => {
      actions.closeMenu();
      for (const viewport of editors.views) viewport.menu(menu, editor);
    }),
  );
  plugin.registerMarkdownPostProcessor((el, context) => {
    if (
      el.querySelector('input.task-list-item-checkbox') === null ||
      el.closest('.internal-embed,.markdown-embed') !== null
    )
      return;
    const file = plugin.app.vault.getFileByPath(context.sourcePath);
    if (file === null) return;
    const section = new NoteSection(el, context, file, actions);
    sections.add(section);
    section.register(() => {
      sections.delete(section);
    });
    context.addChild(section);
  });

  const paths = new Set<string>();
  let pending = false;
  let disposed = false;
  const refresh = (settings: boolean): void => {
    if (disposed) return;
    if (settings && editors.configure()) plugin.app.workspace.updateOptions();
    editors.refresh(settings, paths);
    for (const section of sections) {
      if (settings) section.render();
      else section.refresh(paths);
    }
    paths.clear();
  };
  const schedule = (changed: readonly string[]): void => {
    if (!options.settings.noteTaskCheckboxes) return;
    for (const path of changed) paths.add(path);
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      refresh(false);
    });
  };
  const unsubscribe = options.tasks.queries.subscribe((event) => {
    if (event.type === 'renamed') schedule([event.oldPath, event.newPath]);
    else schedule(event.type === 'changed' ? event.files : []);
  });
  const reconciled = options.tasks.queries.subscribeReconciled(schedule);
  plugin.register(() => {
    reconciled();
    disposed = true;
    unsubscribe();
    actions.dispose();
    for (const section of sections) section.unload();
    sections.clear();
  });
  return () => {
    refresh(true);
  };
}
