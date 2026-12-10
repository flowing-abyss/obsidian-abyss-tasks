import { normalizePath, type DataAdapter } from 'obsidian';
import type { RuleStoragePort } from './RuleStore';

type RuleAdapter = Pick<DataAdapter, 'exists' | 'read' | 'process' | 'write'>;
const writes = new WeakMap<RuleAdapter, Promise<void>>();

export class ObsidianRuleStorage implements RuleStoragePort {
  private readonly path: string;

  constructor(
    private readonly adapter: RuleAdapter,
    pluginDirectory: string,
  ) {
    this.path = normalizePath(`${pluginDirectory}/automation.json`);
  }

  async read(): Promise<string | null> {
    await writes.get(this.adapter);
    return await this.readCurrent();
  }

  private async readCurrent(): Promise<string | null> {
    return (await this.adapter.exists(this.path)) ? await this.adapter.read(this.path) : null;
  }

  write(expected: string | null, content: string): Promise<void> {
    // A replacement plugin instance can open while the old instance's last save drains.
    const predecessor = writes.get(this.adapter) ?? Promise.resolve();
    const work = predecessor.then(() => this.replace(expected, content));
    const drained = work.then(
      () => undefined,
      () => undefined,
    );
    writes.set(this.adapter, drained);
    return work.finally(() => {
      if (writes.get(this.adapter) === drained) writes.delete(this.adapter);
    });
  }

  private async replace(expected: string | null, content: string): Promise<void> {
    const previous = await this.readCurrent();
    if (previous === content) return; // A prior save may have lost its acknowledgement.
    if (previous !== expected)
      throw Error('automation.json changed on disk. Reload Rules to review it.');
    if (previous === null) {
      // The public adapter provides no exclusive create operation across devices.
      await this.adapter.write(this.path, content);
    } else {
      await this.adapter.process(this.path, (current) => {
        if (current !== expected && current !== content)
          throw Error('automation.json changed during the save.');
        return content;
      });
    }
    if ((await this.adapter.read(this.path)) !== content)
      throw Error('Could not confirm the contents of automation.json.');
  }
}
