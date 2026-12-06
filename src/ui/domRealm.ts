type NodeType =
  | 'Node'
  | 'Element'
  | 'HTMLElement'
  | 'HTMLInputElement'
  | 'HTMLTextAreaElement'
  | 'HTMLButtonElement';

/** Obsidian nodes may be created in one window and displayed in another. */
export function isRealmNode<K extends NodeType>(
  target: EventTarget | null | undefined,
  type: K,
): target is InstanceType<(typeof window)[K]> {
  if (target == null || !('ownerDocument' in target)) return false;
  const node = target as {
    readonly ownerDocument: Node['ownerDocument'];
    readonly constructorWin?: Document['defaultView'];
    readonly defaultView?: Document['defaultView'];
  };
  const ownerWindow = node.ownerDocument?.defaultView ?? node.defaultView;
  if (ownerWindow != null && target instanceof ownerWindow[type]) return true;
  // An adopted node retains the prototypes of its creation window.
  const creationWindow = node.constructorWin;
  return creationWindow != null && target instanceof creationWindow[type];
}

export function isRealmHTMLElement(target: EventTarget | null): target is HTMLElement {
  return isRealmNode(target, 'HTMLElement');
}
