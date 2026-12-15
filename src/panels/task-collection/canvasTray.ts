type Rows = 1 | 2;

/** Snap between full rows. A cancelled gesture never changes the saved preference. */
export function trayDivider(
  tray: HTMLElement,
  read: () => Rows,
  preview: (rows: Rows) => void,
  commit: (rows: Rows) => void,
): HTMLElement {
  const grip = tray.createDiv({
    cls: 'abyss-canvas-resize',
    attr: {
      role: 'separator',
      tabindex: '0',
      'aria-valuemin': '1',
      'aria-valuemax': '2',
    },
  });
  let drag: { id: number; y: number; rows: Rows } | undefined;
  grip.onpointerdown = (event) => {
    if (event.button !== 0 || drag !== undefined) return;
    event.preventDefault();
    if (event.isTrusted) grip.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, y: event.clientY, rows: read() };
  };
  grip.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    const distance = drag.y - event.clientY;
    // Keep a small dead zone around the starting position so the handle
    // does not flicker when the pointer rests near the switching point.
    if (Math.abs(distance) >= 28) preview(distance > 0 ? 2 : 1);
    else if (Math.abs(distance) < 12) preview(drag.rows);
  };
  grip.onpointerup = (event) => {
    if (drag?.id !== event.pointerId) return;
    const start = drag.rows;
    drag = undefined;
    if (read() !== start) commit(read());
  };
  grip.onlostpointercapture = grip.onpointercancel = (event) => {
    if (drag?.id !== event.pointerId) return;
    const start = drag.rows;
    drag = undefined;
    preview(start);
  };
  grip.onkeydown = (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    const rows = event.key === 'ArrowUp' ? 2 : 1;
    if (rows === read()) return;
    preview(rows);
    commit(rows);
  };
  return grip;
}
