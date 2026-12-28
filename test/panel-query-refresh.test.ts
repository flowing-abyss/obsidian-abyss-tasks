import { afterEach, describe, expect, it, vi } from 'vitest';
import { PanelQueryRefresh } from '../src/views/PanelQueryRefresh';
import { expectDefined } from './helpers';

function setup() {
  vi.useFakeTimers();
  const refresh = vi.fn<() => void>();
  const updates = new PanelQueryRefresh(refresh);
  const win = expectDefined(activeDocument.defaultView);
  const visible = vi.spyOn(activeDocument, 'visibilityState', 'get').mockReturnValue('visible');
  const frame = vi.spyOn(win, 'requestAnimationFrame').mockReturnValue(141);
  const cancel = vi.spyOn(win, 'cancelAnimationFrame');
  return { refresh, updates, visible, frame, cancel };
}
describe('inspector entry publication', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('coalesces panel refreshes and gives the inspector a frame before reading the latest state', async () => {
    const { refresh, updates, frame } = setup();
    updates.request(activeDocument, true);
    updates.request(activeDocument, true);
    expect(frame).toHaveBeenCalledOnce();
    expectDefined(frame.mock.calls[0])[0](0);
    expect(refresh).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('flushes pending work on migration and ordinary changes', async () => {
    const { updates, refresh, cancel } = setup();
    updates.request(activeDocument, true);
    updates.flush();
    updates.flush();
    expect(refresh).toHaveBeenCalledOnce();
    updates.request(activeDocument, true);
    updates.request(activeDocument, false);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledWith(141);
    await vi.runAllTimersAsync();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('retires the frame and the post-frame task on disposal', async () => {
    const { updates, frame, cancel, refresh } = setup();
    updates.request(activeDocument, true);
    updates.cancel();
    expect(cancel).toHaveBeenCalledWith(141);
    updates.request(activeDocument, true);
    expectDefined(frame.mock.calls[1])[0](1);
    updates.cancel();
    await vi.runAllTimersAsync();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps hidden documents current even without animation frames', async () => {
    const { refresh, updates, visible } = setup();
    updates.request(activeDocument, true);
    await vi.runAllTimersAsync();
    expect(refresh).toHaveBeenCalledOnce();
    visible.mockReturnValue('hidden');
    updates.request(activeDocument, true);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
