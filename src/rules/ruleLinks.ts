import { parseLinks } from '../markdown/links';
export type RuleLinkResolver = (target: string, sourcePath: string) => string | undefined;

export function localLinkTargets(
  title: string,
  description: string | undefined,
  comments: ReadonlyArray<{ readonly text: string }>,
): readonly string[] {
  const texts = [title, description ?? '', ...comments.map((c) => c.text)];
  const targets = new Set<string>();
  for (const token of texts.flatMap((text) => parseLinks(text))) {
    if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(token.target)) targets.add(token.target);
  }
  return [...targets];
}
export function resolveLocalLinks(
  targets: readonly string[],
  filePath: string,
  resolve: RuleLinkResolver,
): string[] {
  const paths = new Set<string>();
  for (const target of targets) {
    const path = resolve(target, filePath);
    if (path?.toLowerCase().endsWith('.md') === true) paths.add(path);
  }
  return [...paths];
}

/** Resolve only the notes present in the synthetic preview. */
export function sampleLinkResolver(
  paths: readonly string[],
): (target: string) => string | undefined {
  const names = new Map<string, string | undefined>();
  for (const path of paths) {
    const full = path.replace(/\.md$/iu, '');
    names.set(full, path);
    const short = full.slice(full.lastIndexOf('/') + 1);
    if (short !== full)
      names.set(short, names.has(short) && names.get(short) !== path ? undefined : path);
  }
  return (target) => names.get((target.split('#')[0] ?? '').replace(/\.md$/iu, ''));
}
