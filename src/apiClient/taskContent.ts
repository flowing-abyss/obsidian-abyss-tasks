import type { ContentPlanV1 } from '../../api';
import { inlineCodeRanges } from '../markdown/inlineCode';
import { parseSourceReferences } from '../markdown/links';
import { ClientFailure } from './failure';

/** Supported literal inline fields only; canonical task codecs retain ownership of all task syntax. */
function authoredAnnotations(before: string): string[] {
  const excluded = [
    ...inlineCodeRanges(before),
    ...parseSourceReferences(before).map((t) => ({ from: t.index, to: t.index + t.raw.length })),
  ];
  const literals: string[] = [];
  let start = -1;
  for (let i = 0; i < before.length; i++) {
    if (before[i] === '[') start = i;
    else if (before[i] === '\n' || before[i] === '\r') start = -1;
    else if (before[i] === ']' && start >= 0) {
      const literal = before.slice(start, i + 1);
      if (literal.includes('::') && !excluded.some((r) => start >= r.from && start < r.to))
        literals.push(literal);
      start = -1;
    }
  }
  return literals;
}
export function preserveAuthoredAnnotations(
  before: string,
  after: string,
  remove: readonly string[] = [],
): string {
  const literals = before.includes('::') ? authoredAnnotations(before) : [];
  if (remove.some((item) => !literals.includes(item)))
    throw new ClientFailure('ANNOTATION', 'The annotation selected for removal is not present.');
  if (literals.length === 0) return after;
  const retained = after.includes('::') ? authoredAnnotations(after) : [];
  const missing = literals.filter((item) => !remove.includes(item) && !retained.includes(item));
  return missing.length === 0 ? after : `${after.trimEnd()} ${missing.join(' ')}`;
}

export function sameReviewedContent(before: ContentPlanV1, after: ContentPlanV1): boolean {
  const values = (plan: ContentPlanV1): string =>
    JSON.stringify([plan.before, plan.after, plan.destination], (key, value: unknown) => {
      if (key === 'source' && typeof value === 'object' && value !== null && 'path' in value)
        return { path: value.path };
      if (
        [
          'target',
          'revision',
          'parentTarget',
          'projectRevision',
          'observedAtMs',
          'runningMsAtObservation',
        ].includes(key)
      )
        return undefined;
      return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
        : value;
    });
  return values(before) === values(after);
}
