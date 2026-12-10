import type { TaskRef, TaskSnapshot } from '../tasks';
import type { PendingRuleArchive } from './ruleFile';

interface AcceptedSources {
  paths(): Iterable<string>;
  roots(path: string): readonly TaskSnapshot[];
  settled(path: string): boolean;
}

export type ArchiveWitness = Required<Pick<PendingRuleArchive, 'sourceDigest' | 'sourceLength'>>;

async function witness(block: string): Promise<ArchiveWitness> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(block));
  return {
    sourceLength: block.length,
    sourceDigest: Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
  };
}

/** A restarted rule can recognize the original block without storing any of its Markdown. */
export class RuleArchiveSources {
  private readonly hashes = new WeakMap<TaskSnapshot, Promise<ArchiveWitness>>();
  private readonly located = new WeakMap<PendingRuleArchive, TaskSnapshot>();
  private readonly missingAt = new WeakMap<PendingRuleArchive, number>();
  constructor(private readonly sources: AcceptedSources) {}

  digest(root: TaskSnapshot): Promise<ArchiveWitness> {
    let cached = this.hashes.get(root);
    if (cached === undefined) {
      cached = witness(root.source.originalBlock);
      this.hashes.set(root, cached);
    }
    return cached;
  }

  async capture(ref: TaskRef): Promise<ArchiveWitness | undefined> {
    const root = this.sources
      .roots(ref.filePath)
      .find((r) => r.ref.line === ref.line && r.ref.revision === ref.revision);
    return root === undefined ? undefined : await this.digest(root);
  }

  private async find(path: string, marker: PendingRuleArchive): Promise<TaskSnapshot | undefined> {
    if (path === marker.destination || !this.sources.settled(path)) return undefined;
    for (const root of this.sources.roots(path)) {
      if (root.source.originalBlock.length !== marker.sourceLength) continue;
      if ((await this.digest(root)).sourceDigest === marker.sourceDigest) return root;
    }
    return undefined;
  }

  private async locate(marker: PendingRuleArchive): Promise<TaskSnapshot | undefined> {
    const original = await this.find(marker.source, marker);
    if (original !== undefined) return original;
    for (const other of this.sources.paths()) {
      if (other === marker.source) continue;
      const relocated = await this.find(other, marker);
      if (relocated !== undefined) return relocated;
    }
    return undefined;
  }

  async interlock(
    markers: readonly PendingRuleArchive[],
    path: string,
    candidate: ArchiveWitness,
    sourceVersion: number,
  ): Promise<string | undefined> {
    for (const marker of markers)
      if (await this.holds(marker, path, candidate, sourceVersion))
        return `Inspect the pending archive from ${marker.source} before archiving this task.`;
    return undefined;
  }

  private async holds(
    marker: PendingRuleArchive,
    path: string,
    candidate: ArchiveWitness,
    sourceVersion: number,
  ): Promise<boolean> {
    if (
      path === marker.source ||
      marker.sourceDigest === undefined ||
      marker.sourceLength === undefined ||
      candidate.sourceDigest === marker.sourceDigest
    )
      return true;
    if (this.missingAt.get(marker) === sourceVersion) return true;
    const known = this.located.get(marker);
    if (
      known !== undefined &&
      this.sources.settled(known.ref.filePath) &&
      this.sources.roots(known.ref.filePath).includes(known)
    )
      return false;
    const original = await this.locate(marker);
    if (original === undefined) {
      this.missingAt.set(marker, sourceVersion);
      return true;
    }
    this.located.set(marker, original);
    return false;
  }
}
