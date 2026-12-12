import type { ApiResultV1, ProjectSummaryV1, TaskDtoV1, TasksApiV1 } from '../../api';

type Data = Record<string, unknown>;
export class McpFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Data = {},
  ) {
    super(message);
  }
}
export function fail(code: string, message: string, details?: Data): never {
  throw new McpFailure(code, message, details);
}
export function checked<T>(result: ApiResultV1<T>): T {
  if (!result.ok) fail(result.error.code, result.error.message);
  return result.value;
}

type Reference = { prefix: string; value: unknown; expires: number; weight: number };
export function randomKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

/** References belong to the same API client across stateless HTTP requests.
 * They pin the reviewed revisions, never just a title or a line number. */
export class McpContext {
  forRequest(signal: AbortSignal): McpContext {
    return new McpContext(this.api, this.open, signal, this.cache);
  }
  constructor(
    readonly api: TasksApiV1,
    readonly open: () => TasksApiV1,
    readonly signal: AbortSignal,
    private readonly cache = { refs: new Map<string, Reference>(), weight: 0, now: Date.now },
  ) {}
  save<T>(prefix: string, value: T): string {
    const ref = `${prefix}_${randomKey()}`;
    const now = this.cache.now();
    const weight = Math.max(256, JSON.stringify(value).length);
    if (weight > 64 * 1024 * 1024)
      fail('RESOURCE_LIMIT', 'Reference exceeds the memory budget. Narrow your search.');
    this.cache.refs.set(ref, { prefix, value, expires: now + 600_000, weight });
    this.cache.weight += weight;
    for (const [id, entry] of this.cache.refs) {
      if (
        id === ref ||
        (entry.expires > now &&
          this.cache.weight <= 128 * 1024 * 1024 &&
          this.cache.refs.size <= 100_000)
      )
        break;
      this.cache.refs.delete(id);
      this.cache.weight -= entry.weight;
    }
    return ref;
  }
  load<T>(ref: string, prefix: string): T {
    const entry = this.cache.refs.get(ref);
    if (entry?.prefix !== prefix || entry.expires <= this.cache.now())
      fail('STALE_REF', 'Unknown or expired reference. Find the item again before writing.');
    return entry.value as T;
  }
  task(dto: TaskDtoV1): string {
    return this.save('t', dto);
  }
  project(dto: ProjectSummaryV1): string {
    return this.save('p', dto);
  }
  getTask(ref: string): TaskDtoV1 {
    return this.load(ref, 't');
  }
  getProject(ref: string): ProjectSummaryV1 {
    return this.load(ref, 'p');
  }
  selection(dtos: readonly TaskDtoV1[]): string {
    return this.save('s', dtos);
  }
  targets(ref: string): readonly TaskDtoV1[] {
    return ref.startsWith('s_') ? this.load(ref, 's') : [this.getTask(ref)];
  }
}
