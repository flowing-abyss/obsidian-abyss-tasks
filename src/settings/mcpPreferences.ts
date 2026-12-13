import * as z from 'zod/v4';

/** Only listener preferences travel with the vault. Credentials stay on the device. */
export const mcpPreferencesSchema = z.object({
  enabled: z.boolean(),
  port: z.int().min(1024).max(65535),
  authorization: z.boolean(),
});

export type McpPreferences = z.infer<typeof mcpPreferencesSchema>;

export interface McpPreferencesStore {
  readDesktopMcp(): McpPreferences | undefined;
  saveDesktopMcp(value: McpPreferences): Promise<void>;
}
