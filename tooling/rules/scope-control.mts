import type { MatrixCase } from './cases.mts';
import type { Config } from './host.mts';

/** Each second fixture has the same task inputs, with local-only dependency IDs to preserve graph identity. */
export function outsideControl(c: MatrixCase, cfg: Pick<Config, 'namespace'>) {
  const prefix = c.group === 'example' ? `qaout${c.id.slice('example-'.length)}-` : 'qaout-';
  const rewrite = (text: string) =>
    text.replace(
      /(🆔\s+|⛔\s+)([\w-]+(?:\s*,\s*[\w-]+)*)/gu,
      (_all: string, marker: string, ids: string) =>
        marker + ids.replace(/[\w-]+/gu, (id) => prefix + id),
    );
  const files = Object.fromEntries(
    Object.entries(c.files).map(([file, text]) => [file, rewrite(text)]),
  );
  return { scope: `${cfg.namespace}/outside-${c.id}`, scenario: { ...c, files } };
}
