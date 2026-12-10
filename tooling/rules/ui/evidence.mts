import { ruleExamples } from '../../../src/rules/ruleExamples';
import type { RuleFile } from '../../../src/rules/ruleFile';
import { generateCases, type MatrixCase } from '../cases.mts';
import {
  application,
  fs,
  hostState,
  ownerDocument,
  path,
  readRecord,
  remote,
  requireValue,
  type Config,
} from '../host.mts';
import { guard, inventory, json } from '../matrix.mts';
import { outsideControl } from '../scope-control.mts';
import {
  accessible,
  ensure,
  named,
  panel,
  pause,
  press,
  shown,
  valueField,
  waitFor,
} from './form.mts';

export const plugin = () => application.plugins.plugins['abyss-tasks'];
export const groupName = 'Release workflow';
export const incompleteName = 'Draft with an empty title condition';
export const description = (c: MatrixCase) => 'Native acceptance for ' + c.definition.name;
export function cases(cfg: Config) {
  const host = hostState(cfg);
  return ruleExamples.map((rule, index) => {
    const scope = cfg.scope + '/' + String(index + 1).padStart(2, '0');
    const c = generateCases(scope, host.today).find((candidate) => candidate.id === rule.id);
    ensure(c, 'Missing recipe fixture ' + rule.id);
    return { ...c, scope, definition: { ...c.definition, name: rule.name } };
  });
}
export function save(cfg: Config, name: string, data: unknown) {
  json(path.join(cfg.out, name + '.json'), data);
}
export function read<T>(cfg: Config, name: string): T {
  return readRecord<T>(path.join(cfg.out, name + '.json'));
}
export type Recipe = ReturnType<typeof cases>[number];
export interface Authored {
  group: string;
  recipes: {
    id: string;
    ruleId: string;
    nodes: Record<string, string>;
    definition: Recipe['definition'];
  }[];
}
export const authoredFile = (cfg: Config) => read<Authored>(cfg, 'authored');
export const saved = () => plugin().rulesStore.state.saved && plugin().rulesStore.state.ready;
export const byName = (name: string) =>
  plugin().rulesStore.state.rules.find((entry) => entry.definition.name === name);
export const requiredRule = (name: string) => requireValue(byName(name), 'Saved rule ' + name);
export function storedFile(cfg: Config): RuleFile {
  return readRecord<RuleFile>(
    path.join(cfg.vault, application.vault.configDir, 'plugins', 'abyss-tasks', 'automation.json'),
  );
}
async function goRules(cfg: Config) {
  guard(cfg);
  if (
    !ownerDocument.querySelector('.abyss-panel-view') ||
    ![...ownerDocument.querySelectorAll('.abyss-panel-view')].some(shown)
  ) {
    ensure(
      application.commands.executeCommandById('abyss-tasks:open-panel'),
      'The Open panel command was unavailable',
    );
  }
  await waitFor(
    () => [...ownerDocument.querySelectorAll('.abyss-panel-view')].find(shown),
    'Open panel',
  );
  if (!panel().querySelector('.abyss-rule-surface')) await press('Rules');
  await waitFor(() => panel().querySelector('.abyss-rule-surface h2'), 'Rules surface');
}
export async function collection(cfg: Config) {
  await goRules(cfg);
  if (named(panel(), 'Back to rules')) await press('Back to rules');
  await waitFor(() => named(panel(), 'New'), 'Rules collection');
}
export function allFiles(cfg: Config, recipes: ReturnType<typeof cases>) {
  return Object.fromEntries(
    recipes.map((c) => {
      const control = outsideControl(c, cfg);
      return [
        c.id,
        {
          inScope: inventory(c, { ...cfg, scope: c.scope }),
          outside: inventory(control.scenario, { ...cfg, scope: control.scope }),
        },
      ];
    }),
  );
}
export async function screenshot(cfg: Config, name: string) {
  guard(cfg);
  const root = panel(),
    win = remote.getCurrentWebContents();
  await pause(120);
  const host = root.getBoundingClientRect();
  const controls = [
    ...root.querySelectorAll(
      'button,textarea,select,input,summary,[role="dialog"],h2,h3,[data-rule-count]',
    ),
  ]
    .filter(shown)
    .map((el) => {
      const box = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        label: accessible(el),
        control: el.getAttribute('data-rule-control') ?? undefined,
        value: valueField(el) ? el.value : undefined,
        checked: el.getAttribute('aria-checked') ?? undefined,
        pressed: el.getAttribute('aria-pressed') ?? undefined,
        disabled: el.matches(':disabled,[aria-disabled="true"]') || undefined,
        rect: [box.x, box.y, box.width, box.height].map(Math.round),
      };
    });
  const inspector = root.querySelector('.abyss-rule-inspector');
  const shortDescription =
    name === 'rules-editor-constrained'
      ? requireValue(
          root.querySelector<HTMLTextAreaElement>('textarea[data-rule-control="Rule description"]'),
          'Missing constrained rule description',
        )
      : undefined;
  const descriptionGeometry = shortDescription && {
    text: shortDescription.value,
    clientHeight: shortDescription.clientHeight,
    scrollHeight: shortDescription.scrollHeight,
  };
  save(cfg, name, {
    viewport: [innerWidth, innerHeight],
    scale: devicePixelRatio,
    panel: [host.x, host.y, host.width, host.height].map(Math.round),
    center: root.querySelector<HTMLElement>('.abyss-rule-surface')?.innerText,
    inspector: inspector && shown(inspector) ? inspector.innerText : undefined,
    controls,
    menus: [...ownerDocument.querySelectorAll('.abyss-rule-picker')].filter(shown).map((menu) => ({
      name: accessible(menu),
      sectionNames: [...menu.querySelectorAll('.abyss-rule-hint')].map((h) => h.textContent),
      options: [...menu.querySelectorAll<HTMLButtonElement>('.abyss-view-state-option')].map(
        (b) => ({ value: b.value, name: accessible(b), selected: b.getAttribute('aria-pressed') }),
      ),
    })),
    descriptionGeometry,
    alerts: [...root.querySelectorAll<HTMLElement>('[role="alert"]')]
      .map((e) => e.innerText)
      .filter(Boolean),
  });
  fs.writeFileSync(path.join(cfg.out, name + '.html'), root.outerHTML);
  const result = await win.debugger.sendCommand('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
  });
  fs.writeFileSync(path.join(cfg.out, name + '.png'), result.data, 'base64');
  if (descriptionGeometry)
    ensure(
      descriptionGeometry.text.length > 0 &&
        descriptionGeometry.clientHeight > 0 &&
        descriptionGeometry.scrollHeight <= descriptionGeometry.clientHeight + 1,
      'The short example description is clipped in the constrained editor',
    );
}
export async function constrained(cfg: Config, action: () => Promise<void>) {
  guard(cfg);
  const debug = remote.getCurrentWebContents().debugger;
  const opened = [application.workspace.leftSplit, application.workspace.rightSplit].filter(
    (dock) => !dock.collapsed,
  );
  try {
    for (const dock of opened) dock.collapse();
    await debug.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await waitFor(() => innerWidth === 390, '390px viewport');
    await waitFor(
      () => panel().getBoundingClientRect().width >= 330,
      '390px viewport with the host sidebars closed',
    );
    await pause(180);
    await action();
  } finally {
    await debug.sendCommand('Emulation.clearDeviceMetricsOverride');
    for (const dock of opened) dock.expand();
    await pause(150);
  }
}
