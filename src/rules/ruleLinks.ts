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
