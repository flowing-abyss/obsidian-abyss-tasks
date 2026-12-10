import { parseLinks, type LinkToken } from '../markdown/links';
import { markdownLinkTargetParts } from '../markdown/linkTarget';
export type RuleLinkResolver = (target: string, sourcePath: string) => string | undefined;

export function localLinkTarget(link: LinkToken): string | undefined {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(link.target)) return undefined;
  return markdownLinkTargetParts(link).resolverTarget;
}

export function localLinkTargets(
  title: string,
  description: string | undefined,
  comments: ReadonlyArray<{ readonly text: string }>,
): readonly string[] {
  const texts = [title, description ?? '', ...comments.map((c) => c.text)];
  const targets = new Set<string>();
  for (const token of texts.flatMap((text) => parseLinks(text))) {
    const target = localLinkTarget(token);
    if (target !== undefined) targets.add(target);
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
  return (target) => names.get(target.replace(/\.md$/iu, ''));
}
