import {
  normalizePath,
  requestUrl,
  type DataAdapter,
  type PluginManifest,
  type RequestUrlParam,
  type RequestUrlResponse,
} from 'obsidian';
import { isLocaleId, type LocaleId, type LocaleStorage } from './LocaleService';

type Adapter = Pick<DataAdapter, 'exists' | 'read' | 'write' | 'process' | 'remove' | 'mkdir'>;
type Request = (request: RequestUrlParam) => Promise<Pick<RequestUrlResponse, 'status' | 'text'>>;

function filename(id: LocaleId): string {
  if (!isLocaleId(id) || id === 'en') throw Error('Unsupported language pack');
  return `${id}.json`;
}

export class ObsidianLocaleStorage implements LocaleStorage {
  private readonly adapter: Adapter;
  private readonly directory: string;

  constructor(
    vault: { adapter: Adapter; configDir: string },
    manifest: Pick<PluginManifest, 'dir' | 'id'>,
    private readonly request: Request = requestUrl,
  ) {
    this.adapter = vault.adapter;
    this.directory = manifest.dir ?? `${vault.configDir}/plugins/${manifest.id}`;
  }

  async download(id: LocaleId): Promise<Pick<RequestUrlResponse, 'status' | 'text'>> {
    return await this.request({
      url: `https://raw.githubusercontent.com/flowing-abyss/obsidian-abyss-tasks/master/i18n/${filename(id)}`,
      throw: false,
    });
  }

  private path(id: LocaleId): string {
    const segments = this.directory.split('/');
    if (
      segments.some(
        (part) => part.trim() === '' || part === '.' || part === '..' || /[:\\\p{Cc}]/u.test(part),
      )
    )
      throw Error('Invalid plugin path');
    return normalizePath(`${this.directory}/locales/${filename(id)}`);
  }

  async read(id: LocaleId): Promise<string | null> {
    const path = this.path(id);
    return (await this.adapter.exists(path)) ? await this.adapter.read(path) : null;
  }

  private async ensureDirectory(): Promise<void> {
    const directory = normalizePath(`${this.directory}/locales`);
    if (await this.adapter.exists(directory)) return;
    try {
      await this.adapter.mkdir(directory);
    } catch (error) {
      // A different locale can create the shared directory concurrently.
      if (!(await this.adapter.exists(directory))) throw error;
    }
  }

  async replace(id: LocaleId, previous: string | null, content: string): Promise<void> {
    const path = this.path(id);
    if (previous === null) {
      await this.ensureDirectory();
      if (await this.adapter.exists(path)) throw Error('Locale cache already exists');
      await this.adapter.write(path, content);
    } else {
      await this.adapter.process(path, (current) => {
        if (current !== previous) throw Error('Locale cache changed');
        return content;
      });
    }
    if ((await this.adapter.read(path)) !== content) throw Error('Locale cache write unconfirmed');
  }

  async remove(id: LocaleId, previous: string): Promise<void> {
    const path = this.path(id);
    if ((await this.read(id)) !== previous) throw Error('Locale cache changed');
    await this.adapter.remove(path);
    if (await this.adapter.exists(path)) throw Error('Locale cache removal unconfirmed');
  }
}
