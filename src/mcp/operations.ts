import * as z from 'zod/v4';
import type { TasksApiV1 } from '../../api';
import { fail } from './context';

type Data = Record<string, unknown>;
type Work = () => Promise<Data>;
export interface Journal {
  load(): unknown;
  store(data: unknown): void;
}
const record = z.object({
  key: z.string(),
  hash: z.string(),
  at: z.number(),
  state: z.string(),
  sent: z.number(),
  confirmed: z.number(),
  requestId: z.string().optional(),
});
type Entry = z.infer<typeof record>;

async function hash(value: unknown): Promise<string> {
  const serialized = JSON.stringify(value, (_key, v: unknown) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => Number(a > b) - Number(a < b)));
  });
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
  return Array.from(new Uint8Array(result), (b) => b.toString(16).padStart(2, '0')).join('');
}

function unresolved(entry: Entry): boolean {
  return entry.state === 'pending' || entry.state === 'unknown';
}
function keepHistory(entries: Entry[]): Entry[] {
  const open = entries.filter(unresolved);
  if (open.length >= 256)
    fail(
      'JOURNAL_FULL',
      'Too many unresolved MCP operations. Check pending changes in the vault before writing.',
    );
  const closed = entries.filter((e) => !unresolved(e));
  return [...open, ...(open.length === 255 ? [] : closed.slice(open.length - 255))];
}
// A later replay must not disclose fields, titles or references from a source
// whose visibility has since changed. Only return receipt facts.
function counters(data: Data): Data {
  const result: Data = {};
  for (const key of [
    'changed',
    'committed',
    'skipped',
    'failed',
    'unknown',
    'noop',
    'notStarted',
    'outcome',
    'code',
    'effects',
    'recovery',
  ]) {
    if (data[key] !== undefined) result[key] = data[key];
  }
  return result;
}
/** One FIFO per vault, shared by every HTTP connection. Only fingerprints and
 * receipt progress survive restarts. Never replay a possibly committed write. */
export class McpOperations {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private stopped = false;
  private active: Entry | undefined;
  private readonly results = new Map<string, Data>();
  constructor(private readonly journal: Journal) {}
  stop(): void {
    this.stopped = true;
  }
  async drained(): Promise<void> {
    await this.tail;
  }

  async write(tool: string, input: Data, work: Work): Promise<Data> {
    if (this.stopped) fail('STOPPED', 'MCP stopped.');
    if (this.pending >= 64) fail('BUSY', 'Write queue is full. Retry with the same key.');
    this.pending++;
    const job = this.tail.then(() => this.execute(tool, input, work));
    this.tail = job.then(
      () => {
        this.pending--;
      },
      () => {
        this.pending--;
      },
    );
    return job;
  }
  private read(): Entry[] {
    const parsed = z.array(record).safeParse(this.journal.load() ?? []);
    if (!parsed.success) fail('JOURNAL', 'Cannot read the local MCP write history.');
    return parsed.data;
  }
  private persist(entries: Entry[]): void {
    this.journal.store(entries);
    if (JSON.stringify(this.journal.load()) !== JSON.stringify(entries))
      fail('JOURNAL', 'Could not save local MCP write history.');
  }
  private replay(previous: Entry, digest: string): Data {
    const { key } = previous;

    if (previous.hash !== digest)
      fail('KEY_CONFLICT', 'Key already used for a different operation. Choose a new key.');
    const cached = this.results.get(key);
    if (cached !== undefined) return cached;
    fail('RECONCILE', 'Previously submitted. Read current state before any new operation.', {
      state: previous.state,
      confirmed: previous.confirmed,
      sent: previous.sent,
    });
  }
  private finalize(entry: Entry): void {
    // A previous plugin instance may finish after a replacement was started.
    // Replace only our own record without discarding its newer neighbours.
    const all = this.read();
    const history = all.filter((e) => e.key !== entry.key);
    if (history.length === all.length) return;
    if (entry.sent === 0 && (unresolved(entry) || entry.state === 'failed')) this.persist(history);
    else this.persist([...history, entry]);
  }
  private async execute(tool: string, input: Data, work: Work): Promise<Data> {
    const [key, digest] = await Promise.all([hash(input['key']), hash([tool, input])]);
    if (this.stopped) fail('STOPPED', 'MCP stopped.');
    if (input['dryRun'] === true) return work();
    const cutoff = Date.now() - 86_400_000;
    const entries = this.read().filter((e) => unresolved(e) || e.at > cutoff);
    const previous = entries.find((e) => e.key === key);
    if (previous !== undefined) return this.replay(previous, digest);
    this.results.delete(key);
    const entry: Entry = {
      key,
      hash: digest,
      at: Date.now(),
      state: 'pending',
      sent: 0,
      confirmed: 0,
    };
    const history = keepHistory(entries);
    this.persist([...history, entry]);
    this.active = entry;
    try {
      const data = await work();
      entry.state = typeof data['outcome'] === 'string' ? data['outcome'] : 'finished';
      if (this.results.size >= 64) this.results.delete(this.results.keys().next().value ?? '');
      this.results.set(key, counters(data));
      return data;
    } finally {
      this.active = undefined;
      this.finalize(entry);
    }
  }

  /** Wrap only mutation methods. This also covers temporary clients for bulk edits. */
  instrument(api: TasksApiV1): TasksApiV1 {
    const track =
      <I extends { requestId: string }, O, R extends { ok: boolean }>(
        call: (input: I, options?: O) => Promise<R>,
      ) =>
      async (input: I, options?: O): Promise<R> => {
        const entry = this.active;
        if (this.stopped || entry === undefined) fail('STOPPED', 'No active write.');
        entry.requestId = input.requestId;
        entry.sent++;
        const entries = this.read();
        if (!entries.some((e) => e.key === entry.key && e.hash === entry.hash))
          fail('JOURNAL', 'Missing local write record.');
        this.persist([...entries.filter((e) => e.key !== entry.key), entry]);
        const result = await call(input, options);
        if (result.ok) entry.confirmed++;
        return result;
      };
    const { tasks: t, projects: p } = api;
    return {
      ...api,
      tasks: {
        ...t,
        complete: track(t.complete),
        setStatus: track(t.setStatus),
        toggleCompletion: track(t.toggleCompletion),
        ...(t.editDependencies !== undefined && { editDependencies: track(t.editDependencies) }),
        ...(t.apply !== undefined && { apply: track(t.apply) }),
        ...(t.create !== undefined && { create: track(t.create) }),
      },
      ...(p !== undefined && {
        projects: {
          ...p,
          create: track(p.create),
          update: track(p.update),
          moveTask: track(p.moveTask),
          createTask: track(p.createTask),
        },
      }),
    };
  }
}
