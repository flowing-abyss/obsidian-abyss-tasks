/** Advance a scroller under a held drag. A clamped boundary stops requesting animation frames. */
export function scrollAtDragEdge(
  element: HTMLElement,
  coordinate: number,
  horizontal: boolean,
): boolean {
  const rect = element.getBoundingClientRect();
  const start = horizontal ? rect.left : rect.top;
  const end = horizontal ? rect.right : rect.bottom;
  const offset = horizontal ? 'scrollLeft' : 'scrollTop';
  const before = element[offset];
  if (coordinate < start + 32) element[offset] -= 10;
  else if (coordinate > end - 32) element[offset] += 10;
  return element[offset] !== before;
}
