// @vitest-environment node
import postcss from 'postcss';
import { expect, it } from 'vitest';
import { createCssReader } from './cssHelpers';
import { loadPluginStyles } from './helpers';

const css = await loadPluginStyles();
const reader = createCssReader(css);
const declarationText = (selector: string) => reader.declarationText(selector);

it('keeps the native label in Live Preview layout and overlays it only while rendered', () => {
  const label = declarationText('.abyss-note-line > .task-list-label');
  expect(label).toContain('visibility: hidden');
  expect(label).not.toContain('display: none');
  expect(declarationText('.abyss-note-line > .abyss-note-checkbox')).toContain('display: none');
  expect(declarationText('.abyss-note-line > .abyss-note-checkbox ~ .task-list-label')).toContain(
    'visibility: visible',
  );
  const overlay = declarationText('.abyss-note-line > .task-list-label ~ .abyss-note-checkbox');
  expect(overlay).toContain('display: inline-block');
  expect(overlay).toContain('vertical-align: middle');
  expect(overlay).toContain('margin-inline: calc(-1 * var(--checkbox-size, 15px) - 0.25em) 0.25em');
  postcss.parse(css).walkRules((rule) => {
    if (/\.abyss-note-(line|checkbox)\b/u.test(rule.selector))
      expect(rule.selector).not.toContain(':has(');
  });
});

it('sizes note markers including blocked controls independently of the panel marker', () => {
  const slot = declarationText('.abyss-note-checkbox');
  expect(slot).toContain('width: var(--checkbox-size, 15px)');
  expect(slot).toContain('height: var(--checkbox-size, 15px)');
  for (const child of ['.abyss-status-marker', '.abyss-status-control']) {
    const control = declarationText(`.abyss-note-checkbox ${child}`);
    expect(control).toContain('position: absolute');
    expect(control).toContain('inset: 0');
  }
  expect(declarationText('.abyss-note-checkbox .abyss-status-marker')).toContain('min-width: 0');
  expect(declarationText('.abyss-note-checkbox .abyss-status-marker svg')).toContain(
    'width: calc(0.7 * var(--checkbox-size, 15px))',
  );
  for (const prefix of ['ul > li.task-list-item', 'ul > li.task-list-item > p']) {
    expect(declarationText(`${prefix} > .abyss-note-checkbox`)).toContain(
      'margin-inline-start: calc(-1.5 * var(--checkbox-size, 15px))',
    );
  }
});

it('keeps marker borders and priority controls in sync outside the panel palette', () => {
  const markers = ['.abyss-status-marker', '.abyss-tg-deadline-marker'];
  const controls = [...markers, '.abyss-priority-chip', '.abyss-priority-option-flag'];
  for (const marker of markers) {
    expect(declarationText(`${marker}[data-priority]`)).toContain('border-color: currentcolor');
  }
  const palette = { A: 'red', B: 'orange', C: 'yellow', E: 'blue', F: 'purple' };
  for (const [priority, color] of Object.entries(palette)) {
    for (const control of controls) {
      expect(declarationText(`${control}[data-priority='${priority}']`)).toContain(
        `color: var(--abyss-priority-${priority.toLowerCase()}, var(--color-${color}))`,
      );
    }
  }
});
