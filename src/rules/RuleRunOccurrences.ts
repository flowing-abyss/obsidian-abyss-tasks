import {
  taskNodeRootRef,
  taskNodeSourceLine,
  type TaskAcceptedOccurrenceChange,
  type TaskNodeRef,
  type TaskOccurrenceAddress,
} from '../tasks';

function key(address: TaskOccurrenceAddress): string {
  return JSON.stringify([
    address.filePath,
    address.rootRevision,
    address.rootLine,
    address.nodeOffset,
  ]);
}

function refKey(ref: TaskNodeRef): string {
  const root = taskNodeRootRef(ref);
  return key({
    filePath: root.filePath,
    rootLine: root.line,
    rootRevision: root.revision,
    nodeOffset: taskNodeSourceLine(ref) - root.line,
  });
}

/** A run tracks only attempted occurrences and follows native proof across accepted transitions. */
export class RuleRunOccurrences {
  private readonly tokens = new Map<string, string>();
  private next = 0;

  token(ref: TaskNodeRef): string {
    const address = refKey(ref);
    let token = this.tokens.get(address);
    if (token === undefined) {
      token = String(++this.next);
      this.tokens.set(address, token);
    }
    return token;
  }

  retains(ref: TaskNodeRef | undefined, token: string): boolean {
    return ref !== undefined && this.tokens.get(refKey(ref)) === token;
  }

  accept(change: TaskAcceptedOccurrenceChange): void {
    if (this.tokens.size === 0) return;
    const continued = new Map<string, string>();
    for (const witness of change.witnesses) {
      if (witness.kind === 'created') continue;
      const before = key(witness.before);
      const token = this.tokens.get(before);
      this.tokens.delete(before);
      if (token !== undefined && witness.kind === 'continued')
        continued.set(key(witness.after), token);
    }
    for (const address of change.invalidated) this.tokens.delete(key(address));
    for (const [address, token] of continued) this.tokens.set(address, token);
  }
}
