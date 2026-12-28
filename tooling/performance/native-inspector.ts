import type { TaskSnapshot } from '../../src/tasks';
import { click, closePanels, element, frames, plugin, waitFor } from './native-helpers.ts';
import type { Measure } from './native-scenarios.ts';
import type { Host } from './native-types.ts';
import { bounded } from './profiler.ts';
import { FIXTURE_FOLDER } from './types.ts';

type Entry = 'subtask' | 'comment';
const source = `${FIXTURE_FOLDER}/projects/Project-000.md`;
const selectors = {
  subtask: {
    input: '.abyss-subtask-new-input',
    row: '.abyss-subtask-section .abyss-subtask-label',
  },
  comment: { input: '.abyss-comment-input', row: '.abyss-comment-text' },
};

async function selectTask(token: string): Promise<void> {
  const search = element<HTMLInputElement>('input.abyss-search-global');
  search.value = token;
  search.dispatchEvent(new Event('input', { bubbles: true }));
  const card = await waitFor(
    () =>
      [...activeDocument.querySelectorAll<HTMLElement>('.abyss-center .abyss-task-card')].find(
        (row) => row.querySelector('.abyss-task-title')?.textContent.includes(token) === true,
      ),
    token,
  );
  card.click();
  await waitFor(
    () => activeDocument.querySelector('.abyss-right-title-view')?.textContent.includes(token),
    'inspector selection',
  );
  await frames();
}

async function editor(kind: Entry): Promise<HTMLInputElement | HTMLTextAreaElement> {
  const root = element('.abyss-right');
  if (root.querySelector('.abyss-inspector-tabs') !== null) {
    await click(`[data-inspector-tab="${kind}s"]`);
    await click('.abyss-inspector-tools .abyss-inspector-add');
  } else if (kind === 'subtask') await click('.abyss-subtask-section .abyss-subtask-add-row');
  const input = element<HTMLInputElement | HTMLTextAreaElement>(selectors[kind].input);
  input.focus();
  input.scrollIntoView({ block: 'nearest' });
  await frames();
  if (input.ownerDocument.activeElement !== input || input.clientHeight === 0)
    throw new Error('Inspector editor unavailable');
  return input;
}

function rows(kind: Entry, text: string): HTMLElement[] {
  return [...element('.abyss-right').querySelectorAll<HTMLElement>(selectors[kind].row)].filter(
    (row) => row.textContent.trim() === text,
  );
}

function entries(task: TaskSnapshot, kind: Entry): string[] {
  return kind === 'subtask'
    ? task.subtasks.map((child) => child.title)
    : task.comments.map((comment) => comment.text);
}

export function verifyInspectorWrite(before: string, after: string, text: string): void {
  const lines = after.split('\n');
  const added = lines.filter((line) => line.includes(text));
  if (added.length !== 1 || lines.filter((line) => !line.includes(text)).join('\n') !== before)
    throw new Error('Expected only the submitted inspector line to change');
}

async function submit(
  input: HTMLElement,
  kind: Entry,
  text: string,
  record: (phase: string) => void,
): Promise<void> {
  let observer: MutationObserver | undefined;
  const shown = new Promise<void>((resolve) => {
    observer = new MutationObserver(() => {
      if (rows(kind, text).length === 0) return;
      observer?.disconnect();
      resolve();
    });
    observer.observe(element('.abyss-right'), {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  try {
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await bounded(shown, 8000, `inspector ${kind} row`);
    record('row');
    await frames();
    record('paint');
    if (!rows(kind, text).some((row) => row.clientHeight > 0))
      throw new Error('Inspector row missing at rendering opportunity');
  } finally {
    observer?.disconnect();
  }
}

async function entryScenario(
  host: Host,
  measure: Measure,
  size: 'short' | 'long',
  kind: Entry,
): Promise<void> {
  const file = host.vault.getFileByPath(source);
  if (file === null) throw new Error('Missing inspector fixture');
  const token = `inspectorbench${size}`;
  const current = (): TaskSnapshot | undefined =>
    plugin(host)
      .queries.list({ filePath: source })
      .find((task) => task.title.includes(token));
  const owner = current(),
    original = await host.vault.read(file),
    count = size === 'short' ? 1 : 100;
  const name = `ui.inspector.${size}.${kind}`,
    text = `Capture ${size} ${kind} evidence`;
  if (owner === undefined || entries(owner, kind).length !== count || original.includes(text))
    throw new Error('Unexpected inspector fixture');
  const input = await editor(kind);
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await frames();
  const checkpoints = new Map<string, number>();
  await measure(
    `${name}.confirmed`,
    async () => {
      await submit(input, kind, text, (phase) =>
        checkpoints.set(`${name}.${phase}`, performance.now()),
      );
      await waitFor(() => {
        const row = rows(kind, text)[0];
        if (row?.closest('[aria-busy=true]') !== null) return false;
        const task = current();
        return task !== undefined && entries(task, kind).includes(text);
      }, `${name} indexed`);
      verifyInspectorWrite(original, await host.vault.read(file), text);
      const task = current(),
        matches = rows(kind, text);
      if (
        task === undefined ||
        entries(task, kind).length !== count + 1 ||
        matches.length !== 1 ||
        (matches[0]?.clientHeight ?? 0) === 0 ||
        !element('.abyss-right-title-view').textContent.includes(token)
      )
        throw new Error('Inspector entry lost or duplicated');
      return { before: count, after: count + 1, rows: 1, addedLines: 1 };
    },
    undefined,
    checkpoints,
  );
  activeDocument.querySelector<HTMLElement>(selectors[kind].input)?.blur();
  await frames();
}

export async function inspectorScenarios(host: Host, measure: Measure): Promise<void> {
  if (!host.commands.executeCommandById('abyss-tasks:open-panel')) throw new Error('Missing panel');
  await waitFor(() => activeDocument.querySelector('.abyss-rail-btn'), 'panel rail');
  for (const size of ['short', 'long'] as const) {
    if (activeDocument.querySelector('input.abyss-search-global') === null)
      await click('.abyss-rail-btn[aria-label="Search"]');
    await waitFor(
      () => activeDocument.querySelector('input.abyss-search-global'),
      'inspector search',
    );
    await selectTask(`inspectorbench${size}`);
    for (const kind of ['subtask', 'comment'] as const)
      await entryScenario(host, measure, size, kind);
  }
  await closePanels(host);
}
