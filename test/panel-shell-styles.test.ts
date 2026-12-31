// @vitest-environment node
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  cssDeclarationText,
  cssDeclarations,
  cssRuleContaining,
  normalizeCssSelector,
} from './cssHelpers';
import { expandCompoundSelectorLists } from './support/expandedCss';

function readStyles(): string {
  const styles = ts.sys.readFile(ts.sys.resolvePath(`${import.meta.dirname}/../styles.css`));
  if (styles === undefined) throw new Error('Expected styles.css to be readable');
  return expandCompoundSelectorLists(styles);
}

const css = readStyles();
const centerHeaders = [
  '.abyss-layout--tasks > .abyss-center-shell > .abyss-center > .abyss-center-header',
  '.abyss-layout--search > .abyss-center-shell > .abyss-center > .abyss-center-header',
  '.abyss-center-shell > .abyss-center > .abyss-rule-surface > .abyss-center-header',
  '.abyss-center-shell > .abyss-center > .abyss-statistics > .abyss-center-header',
  '.abyss-layout--projects > .abyss-center-shell > .abyss-center .abyss-center-header',
  '.abyss-layout > .abyss-right > .abyss-rule-inspector > .abyss-center-header',
  '.abyss-layout--calendar > .abyss-center-shell > .abyss-center > .abyss-cal-nav',
].join(', ');

function withoutWhitespace(source: string): string {
  let compact = '';
  for (const character of source) {
    if (
      character !== ' ' &&
      character !== '\n' &&
      character !== '\r' &&
      character !== '\t' &&
      character !== '\f'
    ) {
      compact += character;
    }
  }
  return compact;
}

function countOccurrences(source: string, needle: string): number {
  let count = 0;
  let cursor = 0;
  while (cursor < source.length) {
    const next = source.indexOf(needle, cursor);
    if (next === -1) return count;
    count += 1;
    cursor = next + needle.length;
  }
  return count;
}

const rules = postcss
  .parse(css)
  .nodes.filter((node) => node.type === 'rule')
  .map((rule) => ({
    selector: rule.selector,
    body: rule.nodes
      .filter((node) => node.type === 'decl')
      .map((node) => node.toString())
      .join('\n'),
  }));

function declarationsFor(selector: string): string {
  return cssDeclarationText(css, selector, true);
}

function supplementalTopPaddingPx(selector: string): number {
  const declaration = cssDeclarations(css, selector, true).find(
    (item) => item.prop === 'padding-top',
  );
  const expression = valueParser(declaration?.value ?? '').nodes[0];
  if (expression?.type !== 'function' || expression.value !== 'calc')
    throw new Error('Expected calculated inset');
  return defaultSpacingPx(expression.nodes[0]);
}

function defaultSpacingPx(base: valueParser.Node | undefined): number {
  // Independently documented Default-theme spacing; this assertion guards the desktop geometry.
  const defaults: Record<string, number> = { '--size-4-1': 4, '--size-4-2': 8, '--size-4-3': 12 };
  if (base?.type === 'function' && base.value === 'var')
    return defaults[base.nodes[0]?.value ?? ''] ?? defaultSpacingPx(base.nodes[2]);
  return base?.type === 'word' ? Number.parseFloat(base.value) : NaN;
}

describe('Panel shell top rhythm', () => {
  it('defines one responsive inset and one subtle theme-derived root edge', () => {
    const panel = declarationsFor('.abyss-panel-view');

    expect(panel).toContain('--abyss-shell-top-inset: calc(clamp(3px, 0.4vw, 5px) - 2px)');
    expect(panel).toContain('border-top: 1px solid var(--background-modifier-border)');
    expect(withoutWhitespace(panel)).toContain(
      'border-top-color:color-mix(insrgb,var(--background-modifier-border)60%,transparent)',
    );
    expect(countOccurrences(panel, 'border-top:')).toBe(1);
    expect(panel).toContain('box-sizing: border-box');
    for (const property of ['box-shadow:', 'outline:', 'border-radius:']) {
      expect(panel).not.toContain(property);
    }
  });

  it.each([
    ['.abyss-layout > .abyss-rail', 'var(--size-4-1)', false],
    ['.abyss-layout > .abyss-left > .abyss-left-section:first-child', 'var(--size-4-2)', false],
    [centerHeaders, 'var(--size-4-2)', true],
    ['.abyss-layout > .abyss-right > .abyss-right-header:first-child', 'var(--size-4-3)', false],
  ])(
    'adds the inset to the approved top-level surface %s',
    (selector, existingTopPadding, capped) => {
      const inset = capped
        ? 'min(var(--abyss-shell-top-inset), 5px)'
        : 'var(--abyss-shell-top-inset)';
      const offset =
        selector.includes('.abyss-rail') || selector.includes('.abyss-left')
          ? ' + var(--abyss-nav-offset, 0px)'
          : '';
      expect(withoutWhitespace(declarationsFor(selector))).toContain(
        withoutWhitespace(`padding-top: calc(${existingTopPadding} + ${inset}${offset})`),
      );
    },
  );

  it('uses the measured toolbar height and draws the tab divider inside that height', () => {
    expect(
      cssDeclarationText(css, '.abyss-layout > .abyss-right > .abyss-inspector-tabs:first-child'),
    ).toContain('min-height: var(--abyss-compact-overlay-top, var(--abyss-center-toolbar-height))');
    expect(declarationsFor('.abyss-right .abyss-inspector-tabs')).toContain(
      'box-shadow: inset 0 -1px var(--background-modifier-border-hover)',
    );
    expect(declarationsFor('.abyss-right .abyss-inspector-tabs')).not.toContain('border-bottom:');
  });

  it.each(['tasks', 'rules', 'statistics', 'project-dashboard'])(
    'keeps the docked inspector width in %s overlays unless it would cover the rail',
    (mode) => {
      const overlay = cssDeclarationText(
        css,
        `.abyss-layout--${mode} > .abyss-right.is-compact-open`,
      );
      expect(overlay).not.toMatch(/^(?:width|inline-size):/mu);
      expect(overlay).toContain('max-inline-size: calc(100cqi - 48px)');
    },
  );

  it('measures the modal breakpoint on the element that defines its em width', () => {
    // At 15.6px the modal is 530px wide. A 17px content font would move the threshold to 544px.
    const modal = declarationsFor('.abyss-modal');
    expect(modal).toContain('width: min(max(480px, 34em), calc(100vw - 32px))');
    expect(modal).toContain('container: abyss-inspector / inline-size');
    expect(declarationsFor('.abyss-modal .abyss-modal-body.abyss-inspector')).toContain(
      'container: none / inline-size',
    );
    expect(declarationsFor('.abyss-right.abyss-inspector')).toContain(
      'container: abyss-inspector / size',
    );
  });

  it('lets recovery drafts and task actions scroll inside a short inspector', () => {
    const drafts = declarationsFor('.abyss-detached-drafts');
    expect(drafts).toMatch(/max-height: [^;]*cqh/u);
    expect(drafts).toContain('overflow: auto');
    const menu = declarationsFor('.abyss-context-menu');
    expect(menu).toContain('max-height: var(--abyss-pop-height)');
    expect(menu).toContain('overflow: auto');
  });

  it('keeps toolbar spacing and entry height stable while a keyboard shrinks the inspector', () => {
    postcss.parse(css).walkAtRules('container', (rule) => {
      if (!rule.params.startsWith('abyss-inspector (max-height:')) return;
      expect(
        cssDeclarationText(rule.toString(), '.abyss-right .abyss-inspector-tools'),
      ).not.toContain('padding-block:');
      for (const field of ['.abyss-comment-input', '.abyss-subtask-new-input']) {
        expect(
          cssDeclarationText(rule.toString(), `.abyss-right > [role='tabpanel'] ${field}`),
        ).not.toContain('height:');
      }
    });
    const entry = cssDeclarationText(css, '.abyss-comment-input');
    expect(entry).toContain('font-family: var(--font-interface, var(--font-interface-theme))');
    expect(entry).toContain(
      'min-height: calc(2em * var(--line-height-tight) + var(--size-4-4) + 2px)',
    );
  });

  it('uses theme sizing for the tab strip, tag editor and suggestion list', () => {
    const strip = declarationsFor('.abyss-right .abyss-inspector-tabs');
    const tab = declarationsFor(".abyss-right .abyss-inspector-tabs button[role='tab']");
    // Resting tabs inherit the transparent inspector button style. Keep the accent for selection.
    expect(strip).not.toMatch(/background(?:-color)?:/u);
    expect(tab).not.toMatch(/background(?:-color)?:/u);
    expect(strip).toContain('gap: var(--size-2-1)');
    expect(strip).toContain('padding-inline: var(--size-4-2)');
    expect(tab).toContain('line-height: normal');
    const shape = declarationsFor(
      ".abyss-right.abyss-inspector .abyss-inspector-tabs[role='tablist'] button[role='tab'][data-inspector-tab]",
    );
    expect(shape).toContain('border-radius: calc(var(--radius-m) - var(--size-2-1))');
    expect(shape).toContain('border: 0');
    expect(tab).toContain(
      'height: calc(var(--abyss-toolbar-control-size, var(--input-height)) - 2 * var(--size-2-1))',
    );
    expect(declarationsFor('body.is-mobile .abyss-chip-add--hidden')).toContain('flex-basis: 100%');
    expect(declarationsFor('.abyss-right .abyss-tag-dropdown-anchored .abyss-tag-input')).toContain(
      'height: var(--input-height)',
    );
    expect(declarationsFor('.abyss-tag-dropdown-opt')).toContain('font-size: var(--font-ui-small)');
    expect(declarationsFor('.abyss-tag-dropdown-anchored .abyss-tag-dropdown')).toContain(
      'var(--abyss-pop-height)',
    );
  });

  it('uses a single row and switches icon labels by inspector width', () => {
    const tabs = '.abyss-right .abyss-inspector-tabs';
    expect(declarationsFor(tabs)).toContain('display: grid');
    expect(declarationsFor(tabs)).not.toContain('grid-template-rows:');
    const button = declarationsFor(`${tabs} button[role='tab']`);
    expect(button).not.toContain('font-size:');
    expect(button).toContain('justify-content: center');
    // Keep auto-sized tracks stable when the theme bolds the selected button.
    expect(declarationsFor('.abyss-inspector-caption')).toContain(
      'font-weight: var(--font-normal)',
    );
    const tab = `${tabs} button[role='tab']`;
    const selection = declarationsFor(`${tab}[aria-selected='true']`);
    expect(selection).toContain('background: var(--background-modifier-active-hover)');
    expect(selection).toContain('color: var(--text-accent)');
    expect(selection).not.toContain('box-shadow:');
    expect(declarationsFor(`${tab}.is-drop-target`)).toContain('box-shadow: inset');
    expect(declarationsFor(`${tab}.is-drop-disabled`)).toContain('var(--text-error)');
    const containers = new Map<string, string>();
    postcss.parse(css).walkAtRules('container', (rule) => {
      if (
        rule.params.startsWith('abyss-inspector ') &&
        rule.toString().includes('.abyss-inspector-tabs')
      ) {
        containers.set(rule.params, rule.toString());
      }
    });
    const compact = containers.get('abyss-inspector (width <= 32em)') ?? '';
    const wide = containers.get('abyss-inspector (width > 32em)') ?? '';
    const caption = cssDeclarationText(compact, '.abyss-inspector-tabs svg + span');
    expect(caption).toContain('position: absolute');
    expect(caption).toContain('width: 0');
    expect(caption).not.toContain('display: none');
    expect(wide).not.toContain('display: none');
    expect(declarationsFor('.abyss-inspector-tabs svg')).toContain('flex: none');
    expect(cssDeclarationText(wide, '.abyss-inspector-tabs svg + span')).not.toContain('width: 0');
    expect(cssDeclarationText(wide, tabs)).toContain('grid-template-columns: repeat(5, auto)');
  });

  it('shares section typography between navigation and all collapsible inspector headings', () => {
    const heading = cssRuleContaining(css, [
      '.abyss-left-section-title',
      '.abyss-right-section-label',
    ]);
    expect(heading).toContain('text-transform: uppercase');
    expect(heading).toContain('letter-spacing: 0.05em');
    expect(heading).toContain('font-size: var(--font-ui-smaller)');
  });

  it('leaves room above the title hover and pads both sides of its text equally', () => {
    expect(declarationsFor('.abyss-inspector-meta .abyss-right-header')).toContain(
      'padding: var(--size-2-3) 0 0',
    );
    expect(declarationsFor('.abyss-inspector-meta .abyss-right-title')).toContain(
      'padding: max(var(--size-4-1), (var(--input-height) - 1lh) / 2) var(--size-2-3)',
    );
  });

  it('keeps description text smaller and muted while the editor retains the same type size', () => {
    const summary = '.abyss-right .abyss-inspector-meta';
    expect(declarationsFor(`${summary} .abyss-right-desc`)).toContain(
      'font-size: var(--font-ui-smaller)',
    );
    expect(declarationsFor(`${summary} .abyss-right-desc-view`)).toContain(
      'color: var(--text-muted)',
    );
  });

  it('keeps the editor in flow and confines the comment focus indicator to its input', () => {
    expect(declarationsFor('.abyss-inspector-meta .abyss-right-title-edit')).toContain(
      'display: block',
    );
    const editor = declarationsFor('.abyss-comment-row .abyss-comment-edit-input');
    expect(editor).toContain('overflow-y: hidden');
    expect(editor).toContain('resize: none');
    expect(declarationsFor('.abyss-comment-row.is-editing')).not.toContain('box-shadow:');
    expect(declarationsFor('.abyss-comment-row.is-editing .abyss-comment-disclosure')).toContain(
      'display: none',
    );
    expect(declarationsFor('.abyss-comment-row textarea.abyss-comment-edit-input:focus')).toContain(
      'border-color: var(--interactive-accent)',
    );
  });

  it('calibrates the first task-mode controls to the same 22px plus inset centerline', () => {
    // Existing geometry after each supplemental top padding:
    // rail half-button 18; left row margin 1 + padding 5 + half-icon 8; filter half-height 14.
    const centerlines = [
      supplementalTopPaddingPx('.abyss-layout > .abyss-rail') + 18,
      supplementalTopPaddingPx('.abyss-layout > .abyss-left > .abyss-left-section:first-child') +
        1 +
        5 +
        8,
      supplementalTopPaddingPx(centerHeaders) + 14,
    ];

    expect(centerlines).toEqual([22, 22, 22]);
  });

  it('aligns the mobile rail, Analysis heading and toolbar on the same centerline', () => {
    const mobile = declarationsFor('body.is-mobile .abyss-panel-view');
    expect(mobile).toContain('--abyss-shell-top-inset: 1px');
    expect(mobile).toContain('--abyss-nav-offset: var(--size-4-1)');
    const navOffset = 4;
    const inset = 1;
    const left = '.abyss-layout > .abyss-left > .abyss-left-section:first-child';
    const title = cssDeclarations(css, '.abyss-statistics-navigation h2', true).find(
      (item) => item.prop === 'padding',
    );
    const headingTop = defaultSpacingPx(valueParser(title?.value ?? '').nodes[0]);
    // The default mobile toolbar and rail buttons are 36px. The heading line is 19.2px.
    const center = supplementalTopPaddingPx(centerHeaders) + inset + 18;
    expect(center).toBe(27);
    expect(supplementalTopPaddingPx('.abyss-layout > .abyss-rail') + inset + navOffset + 18).toBe(
      center,
    );
    expect(Math.round(supplementalTopPaddingPx(left) + inset + navOffset + headingTop + 9.6)).toBe(
      center,
    );
  });

  it('does not add the inset to content, grid, empty, section, or modal surfaces', () => {
    const insetSelectors = rules
      .filter((rule) => rule.body.includes('var(--abyss-shell-top-inset)'))
      .map((rule) => normalizeCssSelector(rule.selector));

    expect(insetSelectors).toEqual(
      [
        '.abyss-layout > .abyss-rail',
        '.abyss-layout > .abyss-left > .abyss-left-section:first-child',
        centerHeaders,
        '.abyss-layout > .abyss-right > .abyss-right-header:first-child',
      ].map(normalizeCssSelector),
    );

    for (const selector of [
      '.abyss-center-scroll',
      '.abyss-cal-body',
      '.abyss-right-section',
      '.abyss-center-empty',
      '.abyss-modal-body',
      '.abyss-modal .abyss-right-header',
      '.abyss-layout > .abyss-right > .abyss-right-header',
      'body.is-phone .abyss-layout--calendar > .abyss-center-shell > .abyss-center > .abyss-cal-nav',
    ]) {
      expect(declarationsFor(selector)).not.toContain('var(--abyss-shell-top-inset)');
    }
  });
});

describe('Global search field geometry', () => {
  it('keeps the global search field flexible and bounded without width animation', () => {
    const globalSearch = declarationsFor('.abyss-search-global');
    const focusedGlobalSearch = declarationsFor('.abyss-search-global:focus');

    expect(globalSearch).toContain('flex: 1');
    expect(globalSearch).toContain('min-width: 0');
    expect(globalSearch).toMatch(/max-width:\s*\d+px/);
    expect(globalSearch).toContain('width: auto');
    expect(focusedGlobalSearch).toContain('width: auto');
    expect(globalSearch).toMatch(/transition:\s*border-color/);
    expect(globalSearch).not.toMatch(/transition:[^;]*\bwidth\b/);
  });
});

describe('Visually hidden text', () => {
  it.each([
    '.abyss-sr-only',
    ':is(.abyss-capture-surface--inline .abyss-capture-destination, .abyss-capture-surface--inline .abyss-capture-error)',
    ".abyss-detached-draft > [aria-live='polite']",
    '.abyss-detached-drafts-status',
  ])('keeps %s one pixel in size past the start edge, without clipping', (selector) => {
    expect(declarationsFor(selector)).toBe(
      [
        'position: absolute;',
        'width: 1px;',
        'height: 1px;',
        'padding: 0;',
        'margin: -1px;',
        'overflow: hidden;',
        'inset-inline-start: -10000px;',
        'white-space: nowrap;',
        'border: 0;',
      ].join('\n'),
    );
  });
});
