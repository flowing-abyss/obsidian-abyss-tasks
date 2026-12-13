import TaskCalendarPlugin from '../../src/main';
import { checked, McpContext } from '../../src/mcp/context';
import type { McpPreferences, McpPreferencesStore } from '../../src/settings/mcpPreferences';
import { createAppWithFiles } from '../helpers';

export function mcpStore(): McpPreferencesStore {
  let saved: McpPreferences | undefined;
  return {
    readDesktopMcp: () => saved,
    saveDesktopMcp: (value) => {
      saved = structuredClone(value);
      return Promise.resolve();
    },
  };
}

export async function mcpHarness(files: Record<string, string>) {
  const app = await createAppWithFiles(files);
  await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/abyss-tasks`);
  const plugin = new TaskCalendarPlugin(app, {
    id: 'abyss-tasks',
    name: 'Abyss Tasks',
    version: 'test',
  } as ConstructorParameters<typeof TaskCalendarPlugin>[1]);
  await plugin.onload();
  Object.assign(plugin.settings.projects, {
    membershipQuery: 'projects/',
    createFolder: 'projects',
    taskInsertionMode: 'prepend',
    propertyDefinitionsVersion: 1,
    propertyDefinitions: { 'property:budget': { type: 'number' } },
  });
  plugin.settings.taskPrefix = '';
  plugin.settings.taskLifecycle.addCreatedDate = false;
  await plugin.saveSettings();
  const open = () => checked(plugin.getApi(1, { consumerId: 'abyss-mcp' }));
  const ctx = new McpContext(open(), open, new AbortController().signal);
  (app.workspace as unknown as { setLayoutReady__(): void }).setLayoutReady__();
  checked(await ctx.api.ready());
  return { app, plugin, ctx, open };
}
