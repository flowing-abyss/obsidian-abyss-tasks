import { normalizePath, type DataAdapter } from 'obsidian';
import { RuleStorageConflict, type RuleStoragePort } from './RuleStore';
import { LEGACY_RULES_FILENAME, readRuleFile, RULES_FILENAME } from './ruleFile';

type RuleAdapter = Pick<DataAdapter, 'exists' | 'read' | 'process' | 'write' | 'remove'>;
const writes = new WeakMap<RuleAdapter, Promise<void>>();

export class ObsidianRuleStorage implements RuleStoragePort {
  private readonly path: string;
  private readonly legacyPath: string;
  private lastAttempt: string | undefined;

  constructor(
    private readonly adapter: RuleAdapter,
    pluginDirectory: string,
  ) {
    this.path = normalizePath(`${pluginDirectory}/${RULES_FILENAME}`);
    this.legacyPath = normalizePath(`${pluginDirectory}/${LEGACY_RULES_FILENAME}`);
  }

  read(): Promise<string | null> {
    return this.withFile(() => this.readPath(this.path));
  }

  private async readPath(path: string): Promise<string | null> {
    return (await this.adapter.exists(path)) ? await this.adapter.read(path) : null;
  }

  write(expected: string | null, content: string): Promise<void> {
    return this.withFile(() => this.replace(expected, content));
  }

  private withFile<T>(operation: () => Promise<T>): Promise<T> {
    // A replacement plugin instance can open while the old instance's last save drains.
    const predecessor = writes.get(this.adapter) ?? Promise.resolve();
    const work = predecessor.then(async () => {
      await this.migrateLegacy();
      return await operation();
    });
    const drained = work.then(
      () => undefined,
      () => undefined,
    );
    writes.set(this.adapter, drained);
    return work.finally(() => {
      if (writes.get(this.adapter) === drained) writes.delete(this.adapter);
    });
  }

  private async migrateLegacy(): Promise<void> {
    const legacy = await this.readPath(this.legacyPath);
    if (legacy === null) return;
    const current = await this.readPath(this.path);
    const conflict = (): RuleStorageConflict =>
      new RuleStorageConflict(
        'automation.json and rules.JSON differ. Back up both files, keep the desired version as rules.JSON, move automation.json out of the plugin folder, then retry.',
      );
    if (current !== null && current !== legacy) throw conflict();
    readRuleFile(legacy, LEGACY_RULES_FILENAME);
    // Copy raw bytes to keep extensions, ordering and even the original formatting.
    if (current === null) await this.replace(null, legacy);
    const [source, destination] = await Promise.all([
      this.readPath(this.legacyPath),
      this.readPath(this.path),
    ]);
    if (source !== legacy || destination !== legacy) throw conflict();
    await this.adapter.remove(this.legacyPath);
    if (await this.adapter.exists(this.legacyPath))
      throw Error('Could not finish moving automation.json. Retry after the folder is writable.');
  }

  private async replace(expected: string | null, content: string): Promise<void> {
    const previous = await this.readPath(this.path);
    if (previous === content && (previous === expected || this.lastAttempt === content)) return;
    if (previous !== expected)
      throw new RuleStorageConflict('rules.JSON changed on disk. Reload Rules to review it.');
    this.lastAttempt = content;
    if (previous === null) {
      // The public adapter provides no exclusive create operation across devices.
      await this.adapter.write(this.path, content);
    } else {
      await this.adapter.process(this.path, (current) => {
        if (current !== expected) {
          this.lastAttempt = undefined;
          throw new RuleStorageConflict('rules.JSON changed during the save.');
        }
        return content;
      });
    }
    if ((await this.adapter.read(this.path)) !== content)
      throw Error('Could not confirm the contents of rules.JSON.');
  }
}
