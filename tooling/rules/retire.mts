import { application, ownerWindow, type Config } from './host.mts';
import { processIdentity } from './window.mts';
interface RetiringOwner {
  rulesRuntime?: { idle(): Promise<unknown> };
  rulesStore?: {
    state: { ready: boolean; saved: boolean };
    counterWriter(): (increments: ReadonlyMap<string, number>) => Promise<void>;
  };
}
const reloadKey = Symbol.for('abyss.native.rules.reload-owner');
const current = () => application.plugins.plugins['abyss-tasks'];
/** Capture the actual plugin generation before unloading. Its final native commit can enqueue a store write. */
export async function retiringOwner(read: () => RetiringOwner | undefined) {
  const instance = read();
  const barrier = instance?.rulesStore?.state.ready
    ? instance.rulesStore.counterWriter()
    : undefined;
  if (instance?.rulesRuntime) await instance.rulesRuntime.idle();
  return async () => {
    if (!instance) return;
    if (read() === instance) throw Error('Retiring plugin is still installed');
    if (instance.rulesRuntime) await instance.rulesRuntime.idle();
    // The closed store's counter writer awaits its existing persistence chain before a no-op read.
    if (barrier) await barrier(new Map());
    if (instance.rulesStore && !instance.rulesStore.state.saved)
      throw Error('Retired Rules store still has unsaved writes');
  };
}
export async function retirePlugin() {
  const drain = await retiringOwner(current);
  await application.plugins.disablePlugin('abyss-tasks');
  await drain();
}
export async function beforeReloadOwner(cfg: Config) {
  processIdentity(cfg);
  const drain = await retiringOwner(current);
  Reflect.set(ownerWindow, reloadKey, drain);
  return 'Captured retired owner';
}
export async function afterReloadOwner(cfg: Config) {
  processIdentity(cfg);
  const finish: unknown = Reflect.get(ownerWindow, reloadKey);
  if (typeof finish !== 'function') throw Error('Missing retired owner');
  await (finish as () => Promise<void>)();
  Reflect.deleteProperty(ownerWindow, reloadKey);
  return 'Retired rules work drained';
}
