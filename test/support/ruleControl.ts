import { expectDefined } from '../helpers';

export function ruleControl<T extends HTMLElement = HTMLElement>(
  host: ParentNode,
  name: string,
): T {
  const controls = host.querySelectorAll<T>(
    'button,input,textarea,[role]:not([aria-keyshortcuts]),select',
  );
  return expectDefined(
    [...controls].find((el) => {
      const id = el.getAttribute('aria-labelledby')?.split(' ')[0];
      const labelled =
        id === undefined
          ? undefined
          : (el.ownerDocument.getElementById(id) ?? host.querySelector(`[id="${id}"]`))
              ?.textContent;
      const visible = el.cloneNode(true) as HTMLElement;
      for (const hidden of visible.querySelectorAll('[aria-hidden="true"], .abyss-sr-only'))
        hidden.remove();
      return (el.getAttribute('aria-label') ?? labelled ?? visible.textContent.trim()) === name;
    }),
    name,
  );
}

export function pickRuleValue(host: HTMLElement, label: string, value: string): void {
  const trigger = ruleControl<HTMLButtonElement>(host, label);
  trigger.click();
  const options = host.ownerDocument.querySelectorAll<HTMLButtonElement>(
    '.abyss-rule-picker .abyss-view-state-option',
  );
  expectDefined(
    [...options].find((button) => button.value === value),
    `${label} lacks ${value}`,
  ).click();
}
