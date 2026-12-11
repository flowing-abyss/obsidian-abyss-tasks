/** A conservative minimum-width proof over a syntactically valid Unicode pattern.
 * Backreferences may match empty and assertions never consume. Each branch must
 * consume at least one character before a pattern can authorize a replacement.
 * No expression supplied by the user runs in this inspection. */
interface Branch {
  prior: boolean;
  last: boolean;
  allAlternatives: boolean;
  assertion: boolean;
}
export interface CaptureShape {
  readonly consumes: boolean;
  readonly count: number;
  readonly names: ReadonlySet<string>;
}
export const replacementTokens = /\$(?:\$|&|([1-9]\d?)|<([^<>]+)>)/gu;
function branch(assertion: boolean): Branch {
  return { prior: false, last: false, allAlternatives: true, assertion };
}
function atom(b: Branch, consumes: boolean): void {
  b.prior ||= b.last;
  b.last = consumes;
}
function nonemptyBranch(b: Branch): boolean {
  return b.allAlternatives && (b.prior || b.last) && !b.assertion;
}
function unicodeEscapeWidth(tail: string): number {
  return /^d[89ab][0-9a-f]{2}\\ud[c-f][0-9a-f]{2}/iu.test(tail) ? 12 : 6;
}
function escapeEnd(pattern: string, i: number): number {
  const code = pattern.charAt(i + 1),
    tail = pattern.slice(i + 2);
  if (code === 'k' && tail.startsWith('<')) return pattern.indexOf('>', i + 3) + 1;
  if (['u', 'p', 'P'].includes(code) && tail.startsWith('{'))
    return pattern.indexOf('}', i + 3) + 1;
  if (code === 'u') return i + unicodeEscapeWidth(tail);
  const width: Readonly<Record<string, number>> = { x: 4, c: 3 };
  const size = width[code];
  if (size !== undefined) return i + size;
  if (/[1-9]/u.test(code)) return i + 1 + (/^\d+/u.exec(pattern.slice(i + 1))?.[0].length ?? 1);
  return i + 2;
}
function classEnd(pattern: string, i: number): number {
  for (let pos = i + 1; pos < pattern.length; pos++) {
    if (pattern[pos] === '\\') pos++;
    else if (pattern[pos] === ']') return pos + 1;
  }
  return pattern.length;
}
interface GroupStart {
  end: number;
  assertion: boolean;
  capture: boolean;
  name?: string;
}
function captureName(name: string): string {
  if (!name.includes('\\')) return name;
  // The pattern is already valid. Let RegExp decode its identifier using an empty group body.
  const groups = new RegExp(`(?<${name}>)`, 'u').exec('')?.groups;
  return Object.keys(groups ?? {})[0] ?? name;
}
function groupStart(pattern: string, i: number): GroupStart {
  const tail = pattern.slice(i + 1);
  if (!tail.startsWith('?')) return { end: i + 1, assertion: false, capture: true };
  const name = /^\?<([^=!>][^>]*)>/u.exec(tail);
  if (name?.[1] !== undefined)
    return {
      end: i + 1 + name[0].length,
      assertion: false,
      capture: true,
      name: captureName(name[1]),
    };
  const modifier = /^\?[ims-]*:/u.exec(tail);
  if (modifier !== null)
    return { end: i + 1 + modifier[0].length, assertion: false, capture: false };
  return { end: i + (tail.startsWith('?<') ? 4 : 3), assertion: true, capture: false };
}
interface PatternState {
  current: Branch;
  stack: Branch[];
  count: number;
  names: Set<string>;
}
function groupToken(pattern: string, i: number, state: PatternState): number {
  if (pattern[i] === ')') {
    const closed = state.current;
    state.current = state.stack.pop() ?? branch(false);
    atom(state.current, nonemptyBranch(closed));
    return i + 1;
  }
  const start = groupStart(pattern, i);
  if (start.capture) state.count++;
  if (start.name !== undefined) state.names.add(start.name);
  state.stack.push(state.current);
  state.current = branch(start.assertion);
  return start.end;
}
function quantifier(pattern: string, i: number, b: Branch): number {
  const match = /^\{(\d+)(?:,\d*)?\}/u.exec(pattern.slice(i));
  const token = match?.[0] ?? pattern.charAt(i);
  if (token === '?' || token === '*' || Number(match?.[1]) === 0) b.last = false;
  const end = i + token.length;
  return pattern[end] === '?' ? end + 1 : end;
}
function atomEnd(pattern: string, i: number): number {
  if (pattern[i] === '[') return classEnd(pattern, i);
  return i + ((pattern.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);
}
function token(pattern: string, i: number, state: PatternState): number {
  const b = state.current,
    code = pattern.charAt(i);
  if (code === '(' || code === ')') return groupToken(pattern, i, state);
  if (code === '|') {
    b.allAlternatives &&= b.prior || b.last;
    b.prior = false;
    b.last = false;
    return i + 1;
  }
  if ('?*+{'.includes(code)) return quantifier(pattern, i, b);
  if (code === '\\') {
    atom(b, !/[bBk1-9]/u.test(pattern.charAt(i + 1)));
    return escapeEnd(pattern, i);
  }
  atom(b, code !== '^' && code !== '$');
  return atomEnd(pattern, i);
}
export function inspectRulePattern(pattern: string): CaptureShape {
  const state: PatternState = { current: branch(false), stack: [], count: 0, names: new Set() };
  for (let i = 0; i < pattern.length;) i = token(pattern, i, state);
  return { consumes: nonemptyBranch(state.current), count: state.count, names: state.names };
}
export function validReplacement(shape: CaptureShape, template: string): boolean {
  if (!shape.consumes) return false;
  return [...template.matchAll(replacementTokens)].every((match) => {
    if (match[1] !== undefined) return Number(match[1]) <= shape.count;
    return match[2] === undefined || shape.names.has(match[2]);
  });
}
