import { uiText } from '../../languages/messages';
import type { RuleOrderSide } from '../../rules/ruleOrder';
import { isRealmNode } from '../../ui/domRealm';
import { scrollAtDragEdge } from '../../ui/dragScroll';
import { labelWithElement } from '../../ui/guardedDomWrites';
import { TouchDragActivation } from '../../ui/touchDragActivation';

type Move = (id: string, anchor: string, side: RuleOrderSide) => void;
interface Siblings {
  rows: HTMLElement[];
  move: Move;
}
interface Drop {
  row: HTMLElement;
  side: RuleOrderSide;
  edge: RuleOrderSide | 'left' | 'right';
}

function rowId(row: HTMLElement): string | undefined {
  return row.dataset['ruleNode'] ?? row.dataset['ruleId'];
}

function dropAt(source: HTMLElement, siblings: Siblings, x: number, y: number): Drop | undefined {
  let hit = source.ownerDocument
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>('[aria-keyshortcuts]');
  while (hit != null && !siblings.rows.includes(hit))
    hit = hit.parentElement?.closest<HTMLElement>('[aria-keyshortcuts]');
  if (hit == null || hit === source) return;
  return insertionEdge(source, hit, x, y);
}

function insertionEdge(source: HTMLElement, hit: HTMLElement, x: number, y: number): Drop {
  const rect = hit.getBoundingClientRect();
  const from = source.getBoundingClientRect();
  const cards = source.parentElement;
  if (
    cards !== hit.parentElement ||
    cards?.hasClass('abyss-rule-cards') !== true ||
    from.top >= rect.bottom ||
    rect.top >= from.bottom
  ) {
    const side = y >= rect.top + rect.height / 2 ? 'after' : 'before';
    return { row: hit, side, edge: side };
  }
  const right = x >= rect.left + rect.width / 2;
  const rtl = hit.ownerDocument.defaultView?.getComputedStyle(hit).direction === 'rtl';
  return { row: hit, side: right !== rtl ? 'after' : 'before', edge: right ? 'right' : 'left' };
}

function retainedFocus(
  row: HTMLElement,
): ((replacement: HTMLElement | undefined) => void) | undefined {
  const doc = row.ownerDocument;
  const active = doc.activeElement;
  if (active === null || !row.contains(active)) return;
  const controls = 'button,input,textarea,[role=switch]';
  const at = [...row.querySelectorAll(controls)].indexOf(active);
  return (replacement) => {
    if (active.isConnected || doc.activeElement !== doc.body) return;
    const target = at < 0 ? replacement : replacement?.querySelectorAll<HTMLElement>(controls)[at];
    target?.focus({ preventScroll: true });
  };
}

function keyboardSide(event: KeyboardEvent): RuleOrderSide | undefined {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === 'ArrowUp') return 'before';
  return event.key === 'ArrowDown' ? 'after' : undefined;
}

function pressOrigin(event: PointerEvent): HTMLElement | null {
  const target = event.target;
  if (!isRealmNode(target, 'Element') || event.button !== 0 || event.defaultPrevented) return null;
  if (event.pointerType === 'touch' && !event.isPrimary) return null;
  const control = target.closest(
    'input,textarea,select,button,label,a,[role=switch],[contenteditable]',
  );
  if (control !== null && !control.matches('.abyss-rule-open,.abyss-rule-choice')) return null;
  return target.closest<HTMLElement>('[aria-keyshortcuts]');
}

/** One gesture owner for the form and collection. Only the grabbed row's direct peers accept a drop. */
export class RuleReorder {
  readonly #siblings = new Map<HTMLElement, Siblings>();
  readonly #touch: TouchDragActivation | undefined;
  #cancel: (() => void) | undefined;

  constructor(private readonly host: HTMLElement) {
    const owner = host.ownerDocument.defaultView;
    if (owner !== null) this.#touch = new TouchDragActivation(host, owner, 350);
    host.addEventListener('keydown', this.#key);
    host.addEventListener('pointerdown', this.#press);
  }

  bind(rows: HTMLElement[], kind: string, move: Move): void {
    if (rows.length < 2) return;
    const siblings = { rows, move };
    for (const [i, row] of rows.entries()) {
      this.#siblings.set(row, siblings);
      row.addClass('abyss-long-press');
      const label = row.querySelector<HTMLElement>(
        '.abyss-rule-title,.abyss-rule-line,.abyss-rule-match-mode[aria-pressed=true]',
      );
      if (label !== null) labelWithElement(row, label);
      row.setAttrs({
        tabindex: '0',
        role: 'group',
        'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
        'aria-description': uiText('valueValueOfValueDragOrUse', {
          kind,
          value2: String(i + 1),
          value3: String(rows.length),
        }),
      });
    }
  }

  #move(row: HTMLElement, drop: Drop, group: Siblings): void {
    if (
      group.rows.indexOf(drop.row) ===
      group.rows.indexOf(row) + (drop.side === 'before' ? 1 : -1)
    )
      return;
    const id = rowId(row);
    const anchor = rowId(drop.row);
    if (id === undefined || anchor === undefined) return;
    const restore = retainedFocus(row);
    group.move(id, anchor, drop.side);
    restore?.([...this.#siblings.keys()].find((el) => rowId(el) === id));
  }

  readonly #key = (event: KeyboardEvent): void => {
    const row = event.target;
    const side = keyboardSide(event);
    if (!isRealmNode(row, 'HTMLElement') || side === undefined) return;
    const group = this.#siblings.get(row);
    if (group === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const peer = group.rows[group.rows.indexOf(row) + (side === 'before' ? -1 : 1)];
    if (peer !== undefined) this.#move(row, { row: peer, side, edge: side }, group);
  };

  readonly #press = (event: PointerEvent): void => {
    const row = pressOrigin(event);
    if (row === null) return;
    const group = this.#siblings.get(row);
    if (group === undefined) return;
    this.#cancel?.();
    if (event.pointerType === 'touch') {
      this.#cancel = this.#touch?.arm(
        event,
        () => {
          this.#track(event, row, group, true);
        },
        () => {
          this.#cancel = undefined;
        },
      );
    } else this.#track(event, row, group, false);
  };

  #track(start: PointerEvent, row: HTMLElement, group: Siblings, held: boolean): void {
    const owner = row.ownerDocument.defaultView;
    if (owner === null) return;
    const scroll = row.closest<HTMLElement>('.abyss-rule-body');
    let frame: number | undefined;
    let point: PointerEvent | undefined;
    const listeners = new owner.AbortController();
    let active = held;
    let drop: Drop | undefined;
    if (active) row.addClass('is-picked-up');
    const mark = (next?: Drop): void => {
      if (next?.row === drop?.row && next?.edge === drop?.edge) return;
      if (drop !== undefined) drop.row.removeClass(`is-drop-${drop.edge}`);
      drop = next;
      if (drop !== undefined) drop.row.addClass(`is-drop-${drop.edge}`);
    };
    const scrollFrame = (): void => {
      frame = undefined;
      if (scroll === null || point === undefined || scroll.scrollHeight <= scroll.clientHeight)
        return;
      const { clientX, clientY } = point;
      if (
        !scroll.contains(owner.document.elementFromPoint(clientX, clientY)) ||
        !scrollAtDragEdge(scroll, clientY, false)
      )
        return;
      mark(dropAt(row, group, clientX, clientY));
      frame = owner.requestAnimationFrame(scrollFrame);
    };
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== start.pointerId) return;
      if (!active) {
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 5) return;
        active = true;
        row.addClass('is-picked-up');
        this.#touch?.claim();
      }
      event.preventDefault();
      mark(dropAt(row, group, event.clientX, event.clientY));
      point = event;
      frame ??= owner.requestAnimationFrame(scrollFrame);
    };
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== start.pointerId) return;
      const target =
        event.type === 'pointerup' && active
          ? dropAt(row, group, event.clientX, event.clientY)
          : undefined;
      end();
      if (target !== undefined) this.#move(row, target, group);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      end();
    };
    const end = (): void => {
      this.#cancel = undefined;
      mark();
      row.removeClass('is-picked-up');
      this.#touch?.finish();
      if (frame !== undefined) owner.cancelAnimationFrame(frame);
      listeners.abort();
    };
    this.#cancel = end;
    const { signal } = listeners;
    owner.addEventListener('pointermove', move, { signal });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      owner.addEventListener(event, finish, { signal });
    owner.addEventListener('pointerdown', end, { signal, capture: true });
    owner.addEventListener('keydown', escape, { signal, capture: true });
    owner.addEventListener('blur', end, { signal });
  }

  clear(): void {
    this.#cancel?.();
    this.#siblings.clear();
  }

  dispose(): void {
    this.clear();
    this.#touch?.dispose();
    this.host.removeEventListener('keydown', this.#key);
    this.host.removeEventListener('pointerdown', this.#press);
  }
}
