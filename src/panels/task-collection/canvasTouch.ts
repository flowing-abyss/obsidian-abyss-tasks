import { TouchDragActivation } from '../../ui/touchDragActivation';

interface Point {
  x: number;
  y: number;
}

interface Pinch extends Point {
  dx: number;
  dy: number;
  factor: number;
}

function midpoint(a: PointerEvent, b: PointerEvent): Point & { distance: number } {
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
  };
}

function edgeSpeed(position: number, length: number): number {
  if (position < 32) return (32 - position) / 4;
  if (length - position < 32) return (length - position - 32) / 4;
  return 0;
}

/** A second contact takes over the gesture without dropping the held task. */
export class CanvasTouch {
  readonly #hold: TouchDragActivation;
  #disarm: (() => void) | undefined;
  #pair: [PointerEvent, PointerEvent] | undefined;
  #frame: number | undefined;

  constructor(
    host: HTMLElement,
    private readonly owner: Window,
  ) {
    this.#hold = new TouchDragActivation(host, owner, 350);
  }

  arm(event: PointerEvent, lift: () => void): void {
    this.#disarm = this.#hold.arm(event, lift, () => {
      this.#disarm = undefined;
    });
  }

  claim(): void {
    this.#disarm?.();
    this.#hold.claim();
  }

  pinch(first: PointerEvent, second: PointerEvent): void {
    this.claim();
    this.#pair = [first, second];
  }

  get pinching(): boolean {
    return this.#pair !== undefined;
  }

  move(event: PointerEvent): Pinch | undefined {
    const pair = this.#pair;
    if (pair === undefined) return;
    const index = pair.findIndex((point) => point.pointerId === event.pointerId);
    if (index < 0) return;
    const before = midpoint(...pair);
    pair[index] = event;
    const after = midpoint(...pair);
    return {
      x: before.x,
      y: before.y,
      dx: after.x - before.x,
      dy: after.y - before.y,
      factor: after.distance / before.distance,
    };
  }

  // Give a precise drop close to the bezel time to finish before scrolling.
  follow(event: PointerEvent, rect: DOMRect, pan: (dx: number, dy: number) => boolean): void {
    const x = event.clientX - rect.left,
      y = event.clientY - rect.top;
    if (x < 0 || x > rect.width || y < 0 || y > rect.height) {
      this.stop();
      return;
    }
    const dx = edgeSpeed(x, rect.width),
      dy = edgeSpeed(y, rect.height);
    if (dx === 0 && dy === 0) {
      this.stop();
      return;
    }
    this.#advance = (speed) => pan(dx * speed, dy * speed);
    if (this.#frame !== undefined) return;
    let last = this.owner.performance.now() + 180;
    const frame = (time: number): void => {
      if (time > last) {
        const speed = Math.min(2, (time - last) / 16);
        last = time;
        if (this.#advance?.(speed) !== true) {
          this.stop();
          return;
        }
      }
      this.#frame = this.owner.requestAnimationFrame(frame);
    };
    this.#frame = this.owner.requestAnimationFrame(frame);
  }

  #advance: ((speed: number) => boolean) | undefined;

  stop(): void {
    if (this.#frame !== undefined) this.owner.cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    this.#advance = undefined;
  }

  finish(tap = false): void {
    // On a tap the owning window releases the timer on pointerup and lets
    // the card's ordinary click open the inspector.
    if (!tap) this.#disarm?.();
    this.stop();
    this.#hold.finish();
    this.#pair = undefined;
  }

  dispose(): void {
    this.#hold.dispose();
  }
}
