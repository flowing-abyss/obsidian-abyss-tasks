import { NoteTemplateService } from '../../src/notes/NoteTemplateService';
import { ObsidianTaskDestinationProvider } from '../../src/tasks/infrastructure/obsidian/ObsidianTaskDestinationProvider';
import { runTaskTemplateProvision } from '../../src/tasks/infrastructure/obsidian/taskFileMutationQueue';
import { taskEditPreparationHarness } from './taskEditPreparationHarness';

export async function taskCreatePreparationHarness(
  options: Parameters<typeof taskEditPreparationHarness>[1] = {},
) {
  const configuration = {
    taskFilePath: 'draft/new.md',
    taskTemplatePath: 'template.md',
    capturedToday: '2026-11-07',
    insertion: { type: 'append' as const },
  };
  const h = await taskEditPreparationHarness('- [ ] Existing\n', {
    ...options,
    files: { 'template.md': '# {{title}}\n{{date}} {{time}}\n', ...options.files },
    destination: (app, index) => {
      const notes = new NoteTemplateService(app);
      return new ObsidianTaskDestinationProvider(
        () => configuration,
        (path, template, title) => notes.ensureNote(path, template, title),
        () => false,
        {
          provisionTemplate: (path, work) => runTaskTemplateProvision(app, path, work),
          canonicalize: (path) => path,
          readNote: (path) => {
            const sources = index.projectSources();
            const source = sources.get(path);
            const file = app.vault.getAbstractFileByPath(path);
            return source.type === 'ok' &&
              source.value !== undefined &&
              file !== null &&
              sources.matchesFile(source.value, file)
              ? { file, content: source.value.content }
              : undefined;
          },
          planNote: (path, template, title, execution) =>
            notes.planTaskNote(path, template, title, execution),
        },
      );
    },
  });
  return { ...h, configuration };
}
