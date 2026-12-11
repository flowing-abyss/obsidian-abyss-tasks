import { normalizePath, type DataAdapter } from 'obsidian';
import { RuleStorageConflict, type RuleStoragePort } from './RuleStore';
import { LEGACY_RULES_FILENAME, readRuleFile, RULES_FILENAME } from './ruleFile';

type RuleAdapter = Pick<
  DataAdapter,
  'list' | 'exists' | 'read' | 'process' | 'write' | 'copy' | 'rename' | 'trashLocal'
>;
const writes = new WeakMap<RuleAdapter, Promise<void>>();
const recovering = 'automation.json.migrating';
function migrationConflict(): RuleStorageConflict {
  return new RuleStorageConflict(
    'automation.json and rules.json differ. Back up both files, keep the desired version as rules.json, move automation.json out of the plugin folder, then retry.',
  );
}

export class ObsidianRuleStorage implements RuleStoragePort {
  private readonly path: string;
  private checkedSpelling = false;
  private readonly legacyPath: string;
  private readonly recoveryPath: string;
  private lastAttempt: string | undefined;

  constructor(
    private readonly adapter: RuleAdapter,
    private readonly pluginDirectory: string,
  ) {
    this.path = normalizePath(`${pluginDirectory}/${RULES_FILENAME}`);
    this.legacyPath = normalizePath(`${pluginDirectory}/${LEGACY_RULES_FILENAME}`);
    this.recoveryPath = normalizePath(`${pluginDirectory}/${recovering}`);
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
    const interrupted = await this.readPath(this.recoveryPath);
    if (interrupted !== null) await this.finishMigration(interrupted);
    if (!this.checkedSpelling) {
      await this.normalizeSpelling();
      this.checkedSpelling = true;
    }
    const legacy = await this.readPath(this.legacyPath);
    if (legacy === null) return;
    const current = await this.readPath(this.path);
    if (current !== null && current !== legacy) throw migrationConflict();
    readRuleFile(legacy, LEGACY_RULES_FILENAME);
    if (current === null) await this.copyMissing(this.legacyPath, this.path);
    const [source, destination] = await Promise.all([
      this.readPath(this.legacyPath),
      this.readPath(this.path),
    ]);
    if (source !== legacy || destination !== legacy) throw migrationConflict();
    await this.moveLegacy(this.legacyPath);
    if (await this.adapter.exists(this.legacyPath)) throw migrationConflict();
  }

  private async normalizeSpelling(): Promise<void> {
    const uppercase = normalizePath(`${this.pluginDirectory}/rules.JSON`);
    if (!(await this.adapter.exists(uppercase))) return;
    // exists() can see either spelling on a case-insensitive volume.
    const { files } = await this.adapter.list(this.pluginDirectory);
    if (!files.includes(uppercase)) return;
    const bytes = await this.adapter.read(uppercase);
    readRuleFile(bytes, 'rules.JSON');
    if (files.includes(this.path) && (await this.adapter.read(this.path)) !== bytes)
      throw new RuleStorageConflict(
        'rules.JSON and rules.json differ. Back up both and keep the desired file as rules.json before retrying.',
      );
    await this.moveLegacy(uppercase);
  }

  private async moveLegacy(source: string): Promise<void> {
    // Isolate the actual bytes moved. A synchronizer can replace the original path at any time.
    await this.adapter.rename(source, this.recoveryPath);
    const moved = await this.readPath(this.recoveryPath);
    if (moved === null)
      throw Error(`Could not finish moving ${source}. Retry after the folder is writable.`);
    await this.finishMigration(moved);
  }

  private async copyMissing(source: string, destination: string): Promise<void> {
    try {
      // DataAdapter.copy refuses an occupied destination. Callers verify the winning bytes.
      await this.adapter.copy(source, destination);
    } catch (cause) {
      if (!(await this.adapter.exists(destination))) throw cause;
    }
  }

  private async finishMigration(moved: string): Promise<void> {
    if (!(await this.adapter.exists(this.path))) {
      readRuleFile(moved, recovering);
      await this.copyMissing(this.recoveryPath, this.path);
    }
    const conflict = (await this.readPath(this.path)) !== moved;
    if (conflict) {
      await this.copyMissing(this.recoveryPath, this.legacyPath);
      if ((await this.readPath(this.legacyPath)) !== moved)
        throw new RuleStorageConflict(
          'automation.json, rules.json and automation.json.migrating contain different versions. Back up all three, keep the desired version as rules.json and move the other two out of the plugin folder before retrying.',
        );
    }
    // Local trash retains the bytes even if sync writes to the recovery name during cleanup.
    await this.adapter.trashLocal(this.recoveryPath);
    if (await this.adapter.exists(this.recoveryPath))
      throw Error('Could not retire automation.json.migrating. Check the vault trash and retry.');
    if (conflict) throw migrationConflict();
  }

  private async replace(expected: string | null, content: string): Promise<void> {
    const previous = await this.readPath(this.path);
    if (previous === content && (previous === expected || this.lastAttempt === content)) return;
    if (previous !== expected)
      throw new RuleStorageConflict('rules.json changed on disk. Reload Rules to review it.');
    this.lastAttempt = content;
    if (previous === null) {
      // The public adapter provides no exclusive create operation across devices.
      await this.adapter.write(this.path, content);
    } else {
      await this.adapter.process(this.path, (current) => {
        if (current !== expected) {
          this.lastAttempt = undefined;
          throw new RuleStorageConflict('rules.json changed during the save.');
        }
        return content;
      });
    }
    if ((await this.adapter.read(this.path)) !== content)
      throw Error('Could not confirm the contents of rules.json.');
  }
}
