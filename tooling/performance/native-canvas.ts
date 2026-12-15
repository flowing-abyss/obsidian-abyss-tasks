import type { NativeCdp } from './native-cdp.ts';
import { click, closePanels, element, frames, waitFor } from './native-helpers.ts';
import { prepareProfileTasks, type Measure } from './native-scenarios.ts';
import type { Host } from './native-types.ts';

function countShapes(selector: string): number {
  let total = 0;
  for (const path of activeDocument.querySelectorAll(selector))
    total += path.getAttribute('d')?.match(/M/gu)?.length ?? 0;
  return total;
}

function requireDetail(): void {
  const plane = element('.abyss-canvas-plane');
  if (plane.querySelector('.abyss-canvas-node .abyss-task-card') === null)
    throw new Error('Canvas has no mounted graph cards');
}

async function moveCamera(zoom: boolean): Promise<{ steps: number }> {
  const stage = element('.abyss-canvas-stage');
  const plane = element('.abyss-canvas-plane');
  const rect = stage.getBoundingClientRect();
  for (let i = 0; i < 12; i++) {
    const before = plane.style.transform;
    const zoomStep = i < 6 ? 10 : -10;
    stage.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        ctrlKey: zoom,
        deltaY: zoom ? zoomStep : 150,
      }),
    );
    await frames();
    if (plane.style.transform === before) throw new Error('Canvas camera did not move');
    requireDetail();
  }
  return { steps: 12 };
}

export async function canvasScenarios(
  host: Host,
  measure: Measure,
  cdp: NativeCdp | undefined,
): Promise<void> {
  if (!host.commands.executeCommandById('abyss-tasks:open-panel'))
    throw new Error('Open panel command missing');
  await waitFor(() => activeDocument.querySelector('.abyss-rail-btn'), 'panel rail');
  await frames();
  await prepareProfileTasks();
  await measure('ui.canvas.open', async () => {
    await click('.abyss-task-collection-switcher [aria-label="Canvas view"]');
    requireDetail();
    return { opened: true };
  });
  await cdp?.screenshot('canvas-open');
  await measure('ui.canvas.fit', async () => {
    await click('.abyss-canvas-stage [data-camera="fit"]');
    const tasks = countShapes('.abyss-canvas-overview');
    const links = countShapes('.abyss-canvas-overview-links');
    if (tasks !== 4000 || links !== 4399)
      throw new Error(`Incomplete overview: ${tasks} cards, ${links} links`);
    return { tasks, links };
  });
  await cdp?.screenshot('canvas-fit');
  await measure('ui.canvas.focus', async () => {
    await click('.abyss-canvas-stage [data-camera="focus"]');
    requireDetail();
    element('.abyss-canvas-node.is-focused');
    return { focused: true };
  });
  await measure('ui.canvas.pan', async () => moveCamera(false));
  await measure('ui.canvas.zoom', async () => moveCamera(true));
  await cdp?.screenshot('canvas-detail');
  await closePanels(host);
}
