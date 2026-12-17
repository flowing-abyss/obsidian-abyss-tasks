import { validInputRange } from './taskInputGuards';
import type { TaskInputRange } from './taskInputTypes';

interface InputFragment {
  readonly text: string;
  sourceRange(local: TaskInputRange): TaskInputRange | undefined;
}

// A date must fit in a visible fragment. Normalizing spaces is safe only if
// every boundary can be mapped back to the original UTF-16 source.
function compactSpaces(source: string): { compact: string; offsets: number[] } {
  const offsets: number[] = [];
  let compact = '';
  for (let i = 0; i < source.length; i++) {
    const unit = source[i] ?? '';
    if (/[^\S\r\n]/u.test(unit)) {
      if (compact.endsWith(' ')) continue;
      compact += ' ';
    } else compact += unit;
    offsets.push(i);
  }
  offsets.push(source.length);
  return { compact, offsets };
}

// A hidden span may change how a parser reads the text immediately before
// it. The final fragment only needs a second look if its spacing changed.
export function visibleInputFragments(
  masked: string,
  hidden: readonly TaskInputRange[],
): InputFragment[] {
  const fragments: InputFragment[] = [];
  let from = 0;
  function collect(to: number): void {
    const offset = from;
    const source = masked.slice(offset, to).trimEnd();
    if (source.length === 0) return;
    const { compact, offsets } = compactSpaces(source);
    if (to === masked.length && compact === source) return;
    fragments.push({
      text: compact,
      sourceRange(local) {
        const start = offsets[local.from],
          end = offsets[local.to];
        if (start === undefined || end === undefined) return undefined;
        return { from: offset + start, to: offset + end };
      },
    });
  }
  for (const range of [...hidden].sort((a, b) => a.from - b.from)) {
    if (!validInputRange(masked, range)) continue;
    if (range.from > from) collect(range.from);
    from = Math.max(from, range.to);
  }
  collect(masked.length);
  return fragments;
}
