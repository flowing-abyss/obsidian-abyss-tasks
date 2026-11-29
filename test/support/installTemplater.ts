import type { App, TFile } from 'obsidian';
import { vi } from 'vitest';

export function installTemplater(
  app: App,
  render: (target: TFile) => Promise<string> = async () => '---\nstatus: draft\n---\nTemplate\n',
) {
  const settings = {
    trigger_on_file_creation: true,
    templates_folder: 'templates',
    ignore_folders_on_creation: [{ folder: '' }],
    enable_folder_templates: true,
    folder_templates: [{ folder: '/', template: 'templates/default.md' }],
    enable_file_templates: false,
    file_templates: [] as Array<{ regex: string; template: string }>,
  };
  const parse = vi.fn(async (config: { target: TFile }) => render(config.target));
  const start = vi.fn();
  const finish = vi.fn(async () => {});
  const plugin = {
    settings,
    templater: {
      files_with_pending_templates: new Set<string>(),
      start_templater_task: start,
      end_templater_task: finish,
      create_running_config: (_template: TFile, target: TFile) => ({ target }),
      read_and_parse_template: parse,
    },
  };
  Object.defineProperty(app, 'plugins', { configurable: true, value: { getPlugin: () => plugin } });
  return { settings, parse, start, finish };
}
