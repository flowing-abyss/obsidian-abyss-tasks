import { languageRegistry, type LocaleId } from '../tasks/infrastructure/input/languageRegistry';
export {
  isLocaleId,
  languageRegistry,
  legacyRecognition,
  localeIds,
  resolveLocale,
  type LocaleId,
} from '../tasks/infrastructure/input/languageRegistry';

export type InterfaceLanguage = 'auto' | LocaleId;

type Messages = Readonly<Record<string, string>>;
type Vocabulary = Readonly<Record<string, readonly string[]>>;
export interface LocalePack<Id extends string = LocaleId> {
  readonly schemaVersion: 1;
  readonly locale: Id;
  readonly ui: Messages;
  readonly command: Messages;
  readonly dates: Vocabulary;
  readonly recurrence: Vocabulary;
}

export interface LocaleFailure {
  readonly locale: LocaleId;
  readonly reason: 'network' | 'invalid' | 'unavailable' | 'storage';
}

type Response = { status: number; text: string };
export interface LocaleStorage {
  read(id: LocaleId): Promise<string | null>;
  replace(id: LocaleId, previous: string | null, content: string): Promise<void>;
  remove(id: LocaleId, previous: string): Promise<void>;
  download(id: LocaleId): Promise<Response>;
}

type Schedule = (ms: number, run: () => void) => () => void;
interface Options {
  readonly version: string;
  readonly storage: LocaleStorage;
  readonly onChange?: () => void;
  readonly onFailure?: (error: LocaleFailure, explicit: boolean) => void;
  readonly schedule?: Schedule;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && !/<[!?/a-z]|\p{Cc}/iu.test(value);
}

function safeKey(key: string): boolean {
  return (
    key.trim() !== '' && !['__proto__', 'constructor', 'prototype'].includes(key) && safeText(key)
  );
}

function messages(value: unknown): value is Messages {
  if (!object(value)) return false;
  const pairs = Object.entries(value);
  return (
    pairs.length > 0 &&
    pairs.length <= 8192 &&
    pairs.every(([key, text]) => safeKey(key) && safeText(text))
  );
}

function words(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 128 &&
    value.every(
      (word: unknown) =>
        safeText(word) &&
        word.length <= 64 &&
        word.trim() !== '' &&
        /^[\p{L}\p{M}\p{N} .'-]+$/u.test(word),
    )
  );
}

function vocabulary(value: unknown): value is Vocabulary {
  if (!object(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 128 && entries.every(([key, list]) => safeKey(key) && words(list));
}

function validPack<Id extends string>(value: unknown, id: Id): value is LocalePack<Id> {
  if (!object(value) || Object.keys(value).length !== 6) return false;
  return (
    value['schemaVersion'] === 1 &&
    value['locale'] === id &&
    messages(value['ui']) &&
    messages(value['command']) &&
    vocabulary(value['dates']) &&
    vocabulary(value['recurrence'])
  );
}

const packLimit = 1_048_576;
// Fixed JSON keys, schema, locale, attempt version and failure flag wrap the pack on disk.
const cacheLimit = packLimit + 256;

function parse(text: string, limit: number): unknown {
  if (text.length > limit || new TextEncoder().encode(text).length > limit) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

interface Cache {
  readonly schemaVersion: 1;
  readonly locale: LocaleId;
  readonly attemptVersion: string;
  readonly failed: boolean;
  readonly pack: LocalePack | null;
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/u.test(value);
}

function readCache(text: string, id: LocaleId): Cache {
  const value = parse(text, cacheLimit);
  if (
    !object(value) ||
    Object.keys(value).length !== 5 ||
    value['schemaVersion'] !== 1 ||
    value['locale'] !== id
  )
    throw Error('Unrecognized locale cache');
  const { attemptVersion, failed, pack } = value;
  if (typeof failed !== 'boolean' || !isVersion(attemptVersion))
    throw Error('Invalid locale attempt');
  if (!(failed && pack === null) && !validPack(pack, id)) throw Error('Invalid cached pack');
  return { schemaVersion: 1, locale: id, attemptVersion, failed, pack };
}

function newer(version: string, previous: string): boolean {
  const parts = previous.split('.').map(Number);
  for (const [index, part] of version.split('.').entries()) {
    const difference = Number(part) - (parts[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

const schedule: Schedule = (ms, run) => {
  const timer = window.setTimeout(run, ms);
  return () => {
    window.clearTimeout(timer);
  };
};

// Obsidian's requestUrl has no abort parameter. Retire the wait and its timer even if
// a native request is still in flight. Its eventual result has no access to storage.
function untilTimeout(
  signal: AbortSignal,
  timer: Schedule,
  ms: number,
  request?: Promise<Response>,
): Promise<Response | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: Response | null): void => {
      if (settled) return;
      settled = true;
      cancel();
      signal.removeEventListener('abort', stop);
      resolve(result);
    };
    const stop = (): void => {
      finish(null);
    };
    const cancel = timer(ms, stop);
    signal.addEventListener('abort', stop, { once: true });
    if (request !== undefined) void request.then(finish, stop);
  });
}

function requireActive(signal: AbortSignal): void {
  if (signal.aborted) throw Error('Locale operation cancelled');
}

function transient(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export function parseDownload<Id extends string>(text: string, id: Id): LocalePack<Id> | 'invalid' {
  const value = parse(text, packLimit);
  if (object(value) && typeof value['locale'] === 'string') {
    value['locale'] = value['locale'].toLowerCase();
  }
  return validPack(value, id) ? value : 'invalid';
}

async function download(
  id: LocaleId,
  signal: AbortSignal,
  options: Options,
): Promise<LocalePack | LocaleFailure['reason']> {
  const timer = options.schedule ?? schedule;
  for (const delay of [0, 500, 1500]) {
    if (delay !== 0) await untilTimeout(signal, timer, delay);
    requireActive(signal);
    const response = await untilTimeout(signal, timer, 10000, options.storage.download(id));
    requireActive(signal);
    if (response === null || transient(response.status)) continue;
    if (response.status !== 200) return 'unavailable';
    return parseDownload(response.text, id);
  }
  return 'network';
}

interface Snapshot {
  readonly raw: string;
  readonly entry: Cache;
}

interface Operation {
  readonly controller: AbortController;
  readonly kind: 'install' | 'remove' | 'retry';
  explicit: boolean;
  done: Promise<void>;
}

export class LocaleService {
  private selected: LocaleId = 'en';
  private disposed = false;
  private readonly cache = new Map<LocaleId, Snapshot | null>();
  private readonly unconfirmed = new Map<LocaleId, Snapshot>();
  private readonly installed = new Map<LocaleId, LocalePack>();
  private readonly failures = new Map<LocaleId, LocaleFailure>();
  private readonly jobs = new Map<LocaleId, Operation>();

  constructor(private readonly options: Options) {}

  get locale(): LocaleId {
    return this.selected;
  }
  get current(): LocalePack | undefined {
    return this.installed.get(this.selected);
  }
  get packs(): ReadonlyMap<LocaleId, LocalePack> {
    return this.installed;
  }
  get errors(): ReadonlyMap<LocaleId, LocaleFailure> {
    return this.failures;
  }
  get pending(): ReadonlySet<LocaleId> {
    return new Set(this.jobs.keys());
  }

  async start(id: LocaleId, recognition: readonly LocaleId[]): Promise<void> {
    this.selected = id;
    const locales = new Set([...recognition, id]);
    locales.delete('en');
    await Promise.all(
      [...locales].map(async (locale) => {
        try {
          await this.load(locale);
        } catch {
          if (!this.cache.has(locale) && !this.jobs.has(locale))
            this.fail(locale, 'storage', false);
          return;
        }
        if (this.disposed || this.jobs.has(locale)) return;
        if (locale === this.selected || this.installed.has(locale)) {
          void this.run(locale, 'install', false).catch(() => {
            this.fail(locale, 'storage', false);
          });
        } else if (languageRegistry[locale].legacyOffline !== true && !this.failures.has(locale)) {
          // Settings can sync without the local file. Inherited Russian works offline.
          this.fail(locale, 'unavailable', false);
        }
      }),
    );
    this.changed();
  }

  change(id: LocaleId): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.selected = id;
    this.changed();
    return this.add(id);
  }

  add(id: LocaleId): Promise<void> {
    return this.run(id, 'install', true);
  }
  retry(id: LocaleId): Promise<void> {
    return this.run(id, 'retry', true);
  }
  remove(id: LocaleId): Promise<void> {
    if (id === this.selected) return Promise.resolve();
    return this.run(id, 'remove', true);
  }

  dispose(): void {
    this.disposed = true;
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  private changed(): void {
    if (!this.disposed) this.options.onChange?.();
  }

  private fail(locale: LocaleId, reason: LocaleFailure['reason'], explicit: boolean): void {
    if (this.disposed) return;
    const error = { locale, reason };
    this.failures.set(locale, error);
    this.options.onFailure?.(error, explicit);
    this.changed();
  }

  private run(id: LocaleId, kind: Operation['kind'], explicit: boolean): Promise<void> {
    if (id === 'en' || this.disposed) return Promise.resolve();
    const previous = this.jobs.get(id);
    if (previous !== undefined) {
      if ((previous.kind === 'remove') === (kind === 'remove')) {
        previous.explicit ||= explicit;
        return previous.done;
      }
      if (kind === 'remove') previous.controller.abort();
    } else if (kind === 'install' && !this.needsInstall(id)) return Promise.resolve();
    const job: Operation = {
      controller: new AbortController(),
      kind,
      explicit,
      done: Promise.resolve(),
    };
    this.jobs.set(id, job);
    job.done = this.execute(id, job, previous?.done);
    this.changed();
    return job.done;
  }

  private async execute(
    id: LocaleId,
    job: Operation,
    previous: Promise<void> | undefined,
  ): Promise<void> {
    const { signal } = job.controller;
    try {
      await previous;
      requireActive(signal);
      if (!this.cache.has(id)) await this.load(id);
      else if (this.unconfirmed.has(id)) await this.reconcile(id);
      requireActive(signal);
      if (job.kind === 'remove') await this.forget(id);
      else await this.install(id, job);
    } catch {
      if (!signal.aborted) this.fail(id, 'storage', job.explicit);
    } finally {
      if (this.jobs.get(id) === job) {
        this.jobs.delete(id);
        this.changed();
      }
    }
  }

  private async load(id: LocaleId): Promise<void> {
    const raw = await this.options.storage.read(id);
    // A user operation may have already installed or removed this file while
    // startup waited on a slower local read. The first accepted result owns it.
    if (this.disposed || this.cache.has(id)) return;
    if (raw === null) {
      this.cache.set(id, null);
      return;
    }
    const entry = readCache(raw, id);
    this.cache.set(id, { raw, entry });
    if (entry.pack !== null) this.installed.set(id, entry.pack);
    if (entry.failed) this.failures.set(id, { locale: id, reason: 'unavailable' });
  }

  private async forget(id: LocaleId): Promise<void> {
    const cached = this.cache.get(id);
    if (cached != null) await this.options.storage.remove(id, cached.raw);
    this.cache.set(id, null);
    this.installed.delete(id);
    this.failures.delete(id);
  }

  // A write may have reached disk even if the host failed to confirm it. Only the
  // exact attempted bytes or the original snapshot can be used on the next operation.
  private async reconcile(id: LocaleId): Promise<void> {
    const attempted = this.unconfirmed.get(id);
    if (attempted === undefined) return;
    const observed = await this.options.storage.read(id);
    if (observed === attempted.raw) this.cache.set(id, attempted);
    else if (observed !== (this.cache.get(id)?.raw ?? null)) throw Error('Locale cache changed');
    this.unconfirmed.delete(id);
  }

  private async save(entry: Cache): Promise<void> {
    const raw = JSON.stringify(entry);
    const id = entry.locale;
    const expected = this.cache.get(id)?.raw ?? null;
    if (raw === expected) return;
    const snapshot = { raw, entry };
    this.unconfirmed.set(id, snapshot);
    await this.options.storage.replace(id, expected, raw);
    this.unconfirmed.delete(id);
    this.cache.set(id, snapshot);
  }

  private needsInstall(id: LocaleId): boolean {
    const previous = this.cache.get(id)?.entry;
    return previous === undefined || newer(this.options.version, previous.attemptVersion);
  }

  private async install(id: LocaleId, job: Operation): Promise<void> {
    const previous = this.cache.get(id)?.entry;
    const upgrade = this.needsInstall(id);
    if (!upgrade && job.kind !== 'retry') return;
    const { signal } = job.controller;
    const marker: Cache = {
      schemaVersion: 1,
      locale: id,
      attemptVersion:
        upgrade || previous === undefined ? this.options.version : previous.attemptVersion,
      pack: previous?.pack ?? null,
      failed: true,
    };
    // Persist the attempt before going online. A failed replacement or an interrupted
    // request leaves the previous pack available and an explicit retry on next load.
    await this.save(marker);
    requireActive(signal);
    const result = await download(id, signal, this.options);
    requireActive(signal);
    if (typeof result === 'string') {
      this.fail(id, result, job.explicit);
      return;
    }
    await this.save({ ...marker, failed: false, pack: result });
    requireActive(signal);
    this.installed.set(id, result);
    this.failures.delete(id);
  }
}
