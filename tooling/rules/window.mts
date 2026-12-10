import {
  application,
  fs,
  ownerDocument,
  ownerWindow,
  path,
  remote,
  requireValue,
  type Config,
  type HostWindowState,
} from './host.mts';

export function windowState(): HostWindowState {
  const w = remote.getCurrentWindow();
  return {
    bounds: w.getBounds(),
    normal: w.getNormalBounds(),
    maximized: w.isMaximized(),
    focused: w.isFocused(),
    visible: w.isVisible(),
    theme: ownerDocument.body.className,
    viewport: [ownerWindow.innerWidth, ownerWindow.innerHeight],
  };
}
export function processIdentity(cfg: Config) {
  const vault = fs.realpathSync(application.vault.adapter.getBasePath()),
    profile = fs.realpathSync(remote.app.getPath('userData'));
  if (
    vault !== cfg.vault ||
    profile !== cfg.profile ||
    application.vault.getName() !== 'dev-vault-tasks'
  )
    throw Error('Incorrect isolated vault or application profile');
  return {
    pid: requireValue(
      remote.app.getAppMetrics().find((p) => p.type === 'Browser'),
      'Dedicated host process',
    ).pid,
    profile,
    vault,
    executable: remote.process.execPath,
  };
}
export const identity = (cfg: Config) => JSON.stringify(processIdentity(cfg));
export function quit(cfg: Config) {
  const source = processIdentity(cfg);
  const registered = JSON.parse(
    fs.readFileSync(path.join(cfg.profile, 'obsidian.json'), 'utf8'),
  ) as { vaults: Record<string, { path: string }> };
  const vaults = Object.values(registered.vaults);
  if (
    vaults.length !== 1 ||
    fs.realpathSync(requireValue(vaults[0], 'single dev vault').path) !== cfg.vault
  )
    throw Error('Refusing to quit shared profile');
  ownerWindow.setTimeout(() => remote.app.quit(), 300);
  return JSON.stringify(source);
}
async function settledWindow(maximized: boolean, focused: boolean) {
  const w = remote.getCurrentWindow();
  const until = Date.now() + 2500;
  while ((w.isMaximized() !== maximized || w.isFocused() !== focused) && Date.now() < until)
    await new Promise<void>((r) => ownerWindow.setTimeout(r, 25));
  return windowState();
}
export async function prepareForeground(cfg: Config) {
  processIdentity(cfg);
  const w = remote.getCurrentWindow();
  if (!w.isVisible()) w.show();
  remote.app.focus({ steal: true });
  w.focus();
  w.maximize();
  const state = await settledWindow(true, true);
  if (!state.maximized || !state.focused)
    throw Error('Dedicated window did not maximize and focus');
  return JSON.stringify(state);
}
function originalWindow(cfg: Config) {
  const state = JSON.parse(fs.readFileSync(path.join(cfg.temp, 'host.json'), 'utf8')) as {
    window: HostWindowState;
  };
  return state.window;
}
function restoreBounds(w: ReturnType<typeof remote.getCurrentWindow>, prior: HostWindowState) {
  if (prior.maximized) {
    if (JSON.stringify(w.getNormalBounds()) !== JSON.stringify(prior.normal)) {
      if (w.isMaximized()) w.unmaximize();
      w.setBounds(prior.normal, false);
    }
    w.maximize();
  } else if (w.isMaximized()) w.unmaximize();
  if (!prior.maximized && JSON.stringify(w.getBounds()) !== JSON.stringify(prior.bounds))
    w.setBounds(prior.bounds, false);
}
export function restoreWindow(cfg: Config) {
  processIdentity(cfg);
  const prior = originalWindow(cfg),
    w = remote.getCurrentWindow();
  if (prior.visible && !w.isVisible()) w.show();
  if (prior.focused) {
    remote.app.focus({ steal: true });
    w.focus();
  }
  restoreBounds(w, prior);
  if (!prior.visible && w.isVisible()) w.hide();
  if (prior.focused) w.focus();
  else if (w.isFocused()) w.blur();
  return JSON.stringify(windowState());
}
export function matchingWindow(before: HostWindowState, after: HostWindowState) {
  return (
    after.maximized === before.maximized &&
    after.focused === before.focused &&
    after.visible === before.visible &&
    JSON.stringify(after.bounds) === JSON.stringify(before.bounds) &&
    JSON.stringify(after.normal) === JSON.stringify(before.normal)
  );
}
export async function verifyWindow(cfg: Config) {
  processIdentity(cfg);
  const before = originalWindow(cfg),
    until = Date.now() + 3000;
  let after = windowState();
  while (!matchingWindow(before, after) && Date.now() < until) {
    await new Promise<void>((done) => ownerWindow.setTimeout(done, 25));
    after = windowState();
  }
  return JSON.stringify({ before, after, matched: matchingWindow(before, after) });
}
