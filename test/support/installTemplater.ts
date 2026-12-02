import { Plugin, type App, type TFile } from 'obsidian';
import { App as MockApp } from 'obsidian-test-mocks/obsidian';
import { vi } from 'vitest';

class TemplaterFixture extends Plugin {}

export function registerTemplater(
  app: App,
  members: { templater: object; settings?: object },
): void {
  const manifest = {
    id: 'templater-obsidian',
    name: 'Templater',
    author: '',
    description: 'Templater test fixture',
    version: '1.0.0',
    minAppVersion: '1.0.0',
  };
  const plugin = Object.assign(new TemplaterFixture(app, manifest), members);
  MockApp.fromOriginalType__(app).plugins.registerPlugin__(manifest.id, plugin);
}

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
  registerTemplater(app, plugin);
  return { settings, parse, start, finish };
}
