interface Point {
  x: number;
  y: number;
}

function port(box: HTMLElement, side: 'in' | 'out', origin: DOMRect): Point {
  const rect = box.getBoundingClientRect();
  return {
    x: (side === 'in' ? rect.left : rect.right) - origin.left,
    y: rect.top + rect.height / 2 - origin.top,
  };
}

function connector(start: Point, end: Point): string {
  const { x, y } = start;
  const dx = end.x - x;
  const dy = end.y - y;
  const middle = Math.abs(dy) < 56 ? Math.min(y, end.y) - 62 : y + dy / 2;
  const route =
    dx > 0
      ? `C${x + dx / 2} ${y} ${x + dx / 2} ${end.y} ${end.x} ${end.y}`
      : `h14 V${middle} H${end.x - 14} V${end.y} H${end.x}`;
  return `M${x} ${y} ${route} m-7 -4 l7 4 -7 4`;
}

/** Both endpoints use pane coordinates so a link can cross the unscaled tray. */
export class CanvasLinkPreview {
  readonly #layer: SVGSVGElement;
  readonly #path: SVGPathElement;

  constructor(
    private readonly host: HTMLElement,
    private readonly source: HTMLElement,
    private readonly side: 'in' | 'out',
  ) {
    const doc = host.ownerDocument;
    this.#layer = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.#layer.setAttribute('class', 'abyss-canvas-lines abyss-canvas-wire');
    this.#path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    this.#path.setAttribute('class', 'abyss-canvas-link-preview');
    this.#layer.append(this.#path);
    host.append(this.#layer);
  }

  move(event: PointerEvent, target: HTMLElement | undefined): void {
    const origin = this.host.getBoundingClientRect();
    const outgoing = this.side === 'out';
    const otherSide = outgoing ? 'in' : 'out';
    const fixed = port(this.source, this.side, origin);
    const moving =
      target === undefined
        ? { x: event.clientX - origin.left, y: event.clientY - origin.top }
        : port(target, otherSide, origin);
    this.#path.setAttribute('d', outgoing ? connector(fixed, moving) : connector(moving, fixed));
    this.#path.setAttribute('stroke-dasharray', target === undefined ? '5 3' : 'none');
  }

  remove(): void {
    this.#layer.remove();
  }
}
