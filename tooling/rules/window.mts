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
export async function maximizeWindow(cfg: Config) {
  processIdentity(cfg);
  const w = remote.getCurrentWindow();
  if (!w.isVisible()) w.show();
  remote.app.focus({ steal: true });
  w.focus();
  w.maximize();
  const state = await settledWindow(true, true);
  if (!state.maximized || !state.focused)
    throw Error('Dedicated window did not maximize and focus');
  return state;
}
export async function restoreWindow(cfg: Config) {
  processIdentity(cfg);
  const state = JSON.parse(fs.readFileSync(path.join(cfg.temp, 'host.json'), 'utf8')) as {
    window: HostWindowState;
  };
  const prior = state.window,
    w = remote.getCurrentWindow();
  if (prior.visible && !w.isVisible()) w.show();
  if (prior.focused) {
    remote.app.focus({ steal: true });
    w.focus();
  }
  if (prior.maximized) w.maximize();
  else if (w.isMaximized()) w.unmaximize();
  if (!prior.maximized && JSON.stringify(w.getBounds()) !== JSON.stringify(prior.bounds))
    w.setBounds(prior.bounds, false);
  if (!prior.visible && w.isVisible()) w.hide();
  if (prior.focused) w.focus();
  else if (w.isFocused()) w.blur();
  const after = await settledWindow(prior.maximized, prior.focused);
  return JSON.stringify({
    before: prior,
    after,
    matched:
      after.maximized === prior.maximized &&
      after.focused === prior.focused &&
      after.visible === prior.visible,
  });
}
