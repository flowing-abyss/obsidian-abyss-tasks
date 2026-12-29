// @vitest-environment node
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { cssDeclarationText } from './cssHelpers';
import { cssDeclarationsFor, loadPluginStyles } from './helpers';

const css = await loadPluginStyles();

function declarationsFor(selector: string): string {
  return declarationsForSource(css, selector);
}

function declarationsForSource(source: string, selector: string): string {
  return cssDeclarationText(source, selector);
}

function atRuleBlock(header: string): string {
  const rules: string[] = [];
  postcss.parse(css).walkAtRules((rule) => {
    if (`@${rule.name} ${rule.params}` === header)
      rules.push(rule.nodes?.map((node) => node.toString()).join('\n') ?? '');
  });
  return rules.join('\n');
}

describe('CenterPanel task metadata styles', () => {
  it('lets Canvas and unlinked titles wrap like the Kanban card', () => {
    expect(css).not.toMatch(/\.abyss-canvas[^{}]*\.abyss-task-title-row\s*\{[^}]*line-clamp/u);
    const title = declarationsFor('.abyss-canvas .abyss-task-title-row');
    expect(title).toContain('overflow: auto');
    expect(title).toContain('max-height: 4lh');
    expect(declarationsFor('.abyss-canvas-rail .abyss-task-title-row')).toContain(
      'max-height: 8lh',
    );
    expect(declarationsFor('.abyss-canvas-strip')).toContain('overflow: auto');
  });

  it('resizes the unlinked tray from its full upper edge without taking up header space', () => {
    expect(declarationsFor('.abyss-canvas-tray')).toContain('position: relative');
    const edge = declarationsFor('.abyss-canvas-resize');
    expect(edge).toContain('position: absolute');
    expect(edge).toMatch(/inset: -\d+px 0 auto/u);
    expect(edge).toContain('cursor: ns-resize');
    expect(edge).toContain('touch-action: none');
  });

  it('keeps the Canvas warning in the bottom right and reserves space for the triangle', () => {
    const warning = declarationsFor('.abyss-canvas-warning');
    expect(warning).toContain('bottom: 10px');
    expect(warning).toContain('right: 10px');
    expect(warning).not.toContain('left:');
    expect(declarationsFor('.abyss-canvas-node.has-warning .abyss-task-card')).toContain(
      'padding-right: 30px',
    );
  });

  it('paints keyboard focus on the focusable center without a mouse-focus outline', () => {
    const center = declarationsFor('.abyss-center');
    const focusVisible = declarationsFor('.abyss-center:focus-visible');

    expect(center).not.toContain('outline:');
    expect(focusVisible).toContain('outline: 1px solid var(--background-modifier-border-focus)');
    expect(focusVisible).toContain('outline-offset: -1px');
  });

  it('hangs the marker and the badges from the title baseline', () => {
    const card = declarationsFor('.abyss-task-card');
    const mainRow = declarationsFor('.abyss-task-card-main-row');
    const marker = declarationsFor('.abyss-task-card-main-row .abyss-status-marker');
    const strut = declarationsFor('.abyss-task-card-main-row .abyss-status-marker::before');
    const hanging = [
      '.abyss-status-marker',
      '.abyss-status-control',
      '.abyss-dep-indicator',
      '.abyss-task-delete-btn',
    ].map((child) => declarationsFor(`.abyss-task-card-main-row > ${child}`));
    const metadata = declarationsFor('.abyss-task-card-main-row > .abyss-task-meta-right');
    const dependency = declarationsFor('.abyss-task-badges > .abyss-dep-indicator');
    const deleteStrut = declarationsFor(
      '.abyss-task-card-main-row > .abyss-task-delete-btn::before',
    );
    const compact = atRuleBlock('@container abyss-task-list (max-width: 28rem)');
    const titleRow = declarationsFor('.abyss-task-title-row');
    const recurrenceBadge = declarationsFor('.abyss-task-badges > .abyss-recurrence-badge');
    const countBadge = declarationsFor('.abyss-task-badges > .abyss-task-count-badge');
    const title = declarationsFor('.abyss-task-title');
    const chips = declarationsFor('.abyss-task-card .abyss-task-meta-right > *');
    const deleteButton = declarationsFor('.abyss-task-delete-btn');
    const flat = (declarations: string): string => declarations.replace(/\s+/g, '');

    expect(card).toContain('flex-direction: column');
    expect(card).toContain('min-width: 0');
    expect(card).toContain(
      '--abyss-task-card-title-line: calc(var(--font-ui-medium) * var(--line-height-tight))',
    );
    expect(card).toContain('--abyss-task-card-cap-ratio: 0.36');
    expect(card).toContain(
      '--abyss-task-card-cap-half: calc(var(--font-ui-medium) * var(--abyss-task-card-cap-ratio))',
    );
    expect(mainRow).toContain('display: flex');
    // The glyphs' place inside a line box depends on the font's ascent and descent, which the
    // phone's system font makes a pixel or two taller; the baseline is where the glyphs are.
    expect(mainRow).toContain('align-items: baseline');
    expect(mainRow).not.toContain('align-items: flex-start');
    expect(mainRow).toContain('width: 100%');
    expect(mainRow).toContain('min-width: 0');
    // The marker has no baseline of its own, so a zero-width strut a cap height tall, centred in
    // the marker, ends half a cap height below the centre: baseline alignment then centres the
    // marker on the title's caps. The strut is the first grid item, and the columns stay centred.
    expect(declarationsFor('.abyss-status-marker')).toContain('display: grid');
    expect(declarationsFor('.abyss-status-marker')).toContain('place-items: center');
    expect(marker).toContain('grid-auto-flow: column');
    expect(marker).toContain('justify-content: center');
    expect(strut).toContain("content: ''");
    expect(strut).toContain('inline-size: 0');
    expect(strut).toContain('block-size: calc(2 * var(--abyss-task-card-cap-half))');
    expect(strut).toContain('align-self: center');
    for (const child of hanging) {
      expect(child).not.toContain('margin-block-start');
      expect(child).not.toContain('align-self');
      expect(child).toContain('margin-block-end: -2px');
    }
    expect(dependency).toContain('min-height: var(--abyss-task-card-marker-size)');
    // The delete button is a flex box around its icon, so it gets the same strut as the lock.
    expect(deleteStrut).toContain("content: ''");
    expect(deleteStrut).toContain('inline-size: 0');
    expect(deleteStrut).toContain('block-size: calc(2 * var(--abyss-task-card-cap-half))');
    // The indicator's lock is an inline-flex box around the icon, so its baseline would be the
    // icon's bottom edge; the same strut centres the icon on the caps.
    const lock = declarationsFor('.abyss-task-badges > .abyss-dep-indicator > .abyss-dep-lock');
    const lockStrut = declarationsFor(
      '.abyss-task-badges > .abyss-dep-indicator > .abyss-dep-lock::before',
    );
    expect(lock).toContain('align-items: center');
    expect(lockStrut).toContain("content: ''");
    expect(lockStrut).toContain('inline-size: 0');
    expect(lockStrut).toContain('block-size: calc(2 * var(--abyss-task-card-cap-half))');
    // Chips are boxes, not glyphs; the column keeps the line box.
    expect(metadata).toContain('align-self: flex-start');
    // The compact grid inherits the baseline alignment and keeps the hanging items on row 1.
    expect(declarationsForSource(compact, '.abyss-task-card-main-row')).not.toContain(
      'align-items',
    );
    for (const child of ['.abyss-status-marker', '.abyss-status-control'])
      expect(declarationsForSource(compact, `.abyss-task-card-main-row > ${child}`)).toContain(
        'grid-row: 1',
      );
    expect(declarationsForSource(compact, '.abyss-task-delete-btn')).toContain('grid-row: 1');
    // The row's first line is exactly the title line the chips centre on, whatever line height
    // the host gives the panel (the phone's is taller), so the base rule pins it.
    expect(titleRow).toContain('display: block');
    expect(titleRow).not.toContain('display: flex');
    expect(titleRow).toContain('font-size: var(--font-ui-medium)');
    expect(titleRow).toContain('line-height: var(--line-height-tight)');
    // A badge's baseline is its first item's, the icon, whose bottom edge is half the icon below
    // the badge's centre; raising it to half a cap height puts the centre on the marker's axis.
    for (const badge of [recurrenceBadge, countBadge]) {
      expect(badge).toContain('margin-inline-end: var(--size-2-3)');
      expect(badge).not.toContain('vertical-align: top');
      expect(badge).not.toContain('margin-block-start');
      expect(badge).not.toContain('block-size');
    }
    // The count badge is inline text: the digits sit on its baseline, raised so their cap centre
    // is the title's, and the icon is placed from that baseline so it centres on the digits on
    // every font.
    expect(countBadge).toContain('display: inline-block');
    expect(countBadge).toContain('white-space: nowrap');
    expect(flat(countBadge)).toContain(
      'vertical-align:calc(var(--abyss-task-card-cap-half)-var(--abyss-task-card-cap-ratio)*1em)',
    );
    const countBadgeIcon = declarationsFor('.abyss-task-badges > .abyss-task-count-badge > svg');
    expect(countBadgeIcon).toContain('margin-inline-end: var(--size-2-1)');
    expect(flat(countBadgeIcon)).toContain(
      'vertical-align:calc(var(--abyss-task-card-cap-ratio)*1em-var(--abyss-task-count-badge-icon-size)/2)',
    );
    expect(flat(recurrenceBadge)).toContain(
      'vertical-align:calc(var(--abyss-task-card-cap-half)-var(--abyss-recurrence-badge-icon-size)/2)',
    );
    expect(declarationsFor('.abyss-task-count-badge')).toContain(
      '--abyss-task-count-badge-icon-size: 11px',
    );
    expect(declarationsFor('.abyss-task-count-badge svg')).toContain(
      'width: var(--abyss-task-count-badge-icon-size)',
    );
    expect(title).toContain('display: inline');
    expect(title).not.toContain('flex:');
    expect(chips).toContain('block-size: var(--abyss-task-card-title-line)');
    expect(deleteButton).not.toContain('align-self');
    expect(deleteButton).toContain('height: var(--abyss-task-card-marker-size)');
  });

  it('lets the title and the metadata column split the row by natural width', () => {
    const body = declarationsFor('.abyss-task-body');
    const metadata = declarationsFor('.abyss-task-meta-right');
    const noteName = declarationsFor('.abyss-task-source-note-name');
    const tag = declarationsFor('.abyss-task-tag');

    expect(body).toContain('flex: 1 1 auto');
    expect(metadata).toContain('flex: 0 1 auto');
    expect(metadata).toContain('flex-wrap: wrap');
    expect(metadata).toContain('place-content: flex-start flex-end');
    expect(metadata).not.toContain('overflow: hidden');
    expect(metadata).not.toContain('padding-top');
    expect(noteName).toContain('max-width: 12rem');
    expect(tag).toContain('max-width: 12rem');
    expect(tag).toContain('text-overflow: ellipsis');
    // The ellipsis needs a block container; the shared flex chip would clip without one.
    const columnTag = declarationsFor('.abyss-task-meta-right > .abyss-task-tag');
    expect(columnTag).toContain('display: inline-block');
    expect(columnTag).toContain('line-height: var(--abyss-task-card-title-line)');
  });

  it('underlines the source note name in the chip colour and draws the name muted', () => {
    const chip = declarationsFor('.abyss-task-source-note');

    expect(chip).toContain('color: var(--text-faint)');
    expect(chip).toContain('text-decoration: underline');
    expect(chip).toContain('text-underline-offset: 2px');
    expect(declarationsFor('.abyss-task-source-note-icon')).toContain('color: var(--text-muted)');
    const name = declarationsFor('.abyss-task-source-note-name');
    expect(name).toContain('color: var(--text-muted)');
    expect(name).not.toContain('text-decoration');
    expect(name).not.toContain('text-underline');
    expect(declarationsFor('.abyss-task-source-note--clickable:hover')).toBe(
      'color: var(--text-muted);',
    );
    expect(
      declarationsFor('.abyss-task-source-note--clickable:hover .abyss-task-source-note-name'),
    ).toBe('');
  });

  it('keeps the description inside the title column without widening it', () => {
    const description = declarationsFor('.abyss-task-body > .abyss-task-desc');
    const body = declarationsFor('.abyss-task-body');

    expect(declarationsFor('.abyss-task-card > .abyss-task-desc')).toBe('');
    expect(description).toContain('contain: inline-size');
    expect(body).toContain('min-width: 0');
  });

  it('sizes every toolbar control from one host-derived token', () => {
    expect(declarationsFor('.abyss-panel-view')).toContain(
      '--abyss-toolbar-control-size: var(--input-height)',
    );
    const token = 'var(--abyss-toolbar-control-size)';
    for (const selector of [
      'button.abyss-compact-pane-button',
      '.abyss-view-state-btn',
      '.abyss-center-search',
      '.abyss-cal-nav-btn',
      '.abyss-cal-nav-today',
      '.abyss-cal-nav-month',
      '.abyss-cal-nav-year',
      '.abyss-cal-view-switcher',
      '.abyss-view-switcher',
      'button.abyss-cal-view-btn',
      'button.abyss-view-mode',
      '.abyss-project-table-controls .abyss-view-state-btn',
      '.abyss-center-controls button.abyss-view-mode',
    ]) {
      expect(declarationsFor(selector), selector).toContain(token);
    }
    for (const selector of [
      '.abyss-center-search',
      '.abyss-project-table-controls .abyss-center-search',
      '.abyss-project-table-controls .abyss-view-state-btn',
      '.abyss-center-controls button.abyss-view-mode',
      '.abyss-cal-nav-btn',
      'button.abyss-compact-pane-button',
    ]) {
      expect(declarationsFor(selector), selector).not.toMatch(/(?:block-size|height): \d+px/);
    }
  });

  it('collapses the phone header to one control row', () => {
    expect(declarationsFor('body.is-phone .abyss-panel-view .abyss-center-title')).toContain(
      'display: none',
    );
    const projects = atRuleBlock('@container abyss-panel-layout (max-width: 45rem)');
    expect(declarationsForSource(projects, '.abyss-projects-toolbar')).toContain(
      'grid-template-columns: minmax(0, 1fr)',
    );
    expect(declarationsForSource(projects, '.abyss-projects-title')).toContain('display: none');
    expect(declarationsForSource(projects, '.abyss-project-table-controls')).toContain(
      'justify-self: end',
    );
    expect(
      declarationsFor('body.is-phone .abyss-project-table-controls .abyss-center-search'),
    ).toContain('flex: 1 1 auto');
    expect(
      declarationsForSource(projects, 'body.is-phone .abyss-project-table-controls'),
    ).toContain('justify-self: stretch');
    const narrow = atRuleBlock('@container abyss-panel-layout (max-width: 38rem)');
    expect(declarationsForSource(narrow, '.abyss-task-header .abyss-center-controls')).toContain(
      'flex: 1 1 auto',
    );
  });

  it('lets phone Tasks search yield space to both pane buttons before wrapping', () => {
    const search = declarationsFor('body.is-phone .abyss-task-header .abyss-center-search');
    const controls = declarationsFor('body.is-phone .abyss-layout--tasks .abyss-center-controls');
    expect(search).toContain('flex: 1 1 var(--size-4-8)');
    expect(search).toContain('padding-inline: var(--size-4-1)');
    expect(controls).toContain('gap: var(--size-4-1)');
    for (const surface of ['.abyss-layout--tasks', '.abyss-statistics', '.abyss-rule-surface']) {
      expect(declarationsFor(`body.is-phone ${surface} .abyss-center-header`)).toContain(
        '--abyss-toolbar-control-size: clamp(28px, 10cqi, 36px)',
      );
    }
  });

  it('keeps phone Analysis pane buttons at the same edges and height as Tasks', () => {
    const controls = 'body.is-phone .abyss-statistics .abyss-center-controls';
    expect(declarationsFor(controls)).toBe(
      declarationsFor('body.is-phone .abyss-layout--tasks .abyss-center-controls'),
    );
    expect(declarationsFor(controls)).toContain('flex: 1');
    const period = declarationsFor('body.is-phone .abyss-statistics-controls');
    expect(period).toContain('flex: 1');
    expect(period).toContain('min-inline-size: 0');
    const dropdown = declarationsFor('body.is-phone .abyss-center-controls select[aria-label]');
    expect(dropdown).toContain('inline-size: 100%');
    expect(declarationsFor('body.is-mobile .abyss-center-controls select[aria-label]')).toContain(
      'border-radius: 8px',
    );
  });

  it('extends the phone Rules group choice like the Analysis period', () => {
    const group = declarationsFor('body.is-phone .abyss-center-controls select[aria-label]');
    expect(group).toContain('flex: 1');
    expect(group).toContain('max-width: 100%');
    const mobile = declarationsFor('body.is-mobile .abyss-center-controls select[aria-label]');
    expect(mobile).toContain('border-radius: 8px');
    expect(mobile).toContain('background-color: var(--background-modifier-border)');
    expect(declarationsFor('body.is-phone .abyss-rule-surface .abyss-center-controls')).toContain(
      'flex: 1',
    );
  });

  it('keeps the narrow calendar gap separate from the phone toolbar buttons', () => {
    const narrow = atRuleBlock('@container abyss-task-list (max-width: 20rem)');
    expect(declarationsForSource(narrow, '.abyss-cal-nav')).toContain('gap: var(--size-2-1)');
    for (const surface of ['.abyss-layout--tasks', '.abyss-statistics', '.abyss-rule-surface']) {
      const header = `body.is-phone ${surface} .abyss-center-header`;
      expect(declarationsFor(header)).toContain('gap: var(--size-4-1)');
      expect(declarationsForSource(narrow, header)).toContain('padding-inline: var(--size-4-1)');
      expect(declarationsForSource(narrow, header)).not.toContain('gap:');
    }
    expect(
      declarationsForSource(narrow, 'body.is-phone .abyss-panel-view .abyss-center-header'),
    ).toBe('');
  });

  it('wraps filters and then search below the compact task buttons', () => {
    const compact = atRuleBlock('@container abyss-panel-layout (max-width: 38rem)');
    const filters = declarationsForSource(compact, '.abyss-task-collection-filters');
    expect(filters).toContain('order: 2');
    expect(filters).toContain('flex: 0 0 100%');
    const smallest = atRuleBlock('@container abyss-task-list (width < 246px)');
    expect(declarationsForSource(smallest, '.abyss-layout--tasks .abyss-center-search')).toContain(
      'order: 1',
    );
  });

  it('uses the same mobile control height and icon size on both sides of the divider', () => {
    for (const header of ['.abyss-center-header', '.abyss-cal-nav']) {
      const controls = declarationsFor(`body.is-mobile .abyss-panel-view ${header}`);
      expect(controls).toContain('--abyss-toolbar-control-size: var(--size-4-9)');
      expect(controls).not.toContain('min-height: 0');
    }
    for (const control of [
      '.abyss-view-mode',
      '.abyss-view-state-btn',
      '.abyss-compact-pane-button',
      '.abyss-inspector-tabs',
      '.abyss-inspector-tools',
    ]) {
      const icon = declarationsFor(`body.is-mobile ${control} .svg-icon`);
      expect(icon, control).toContain('inline-size: 18px');
      expect(icon, control).toContain('block-size: 18px');
    }
    expect(declarationsFor('body.is-mobile .abyss-panel-view')).toContain(
      '--abyss-shell-top-inset: 1px',
    );
    expect(declarationsFor('body.is-mobile .abyss-panel-view')).toContain(
      '--abyss-center-toolbar-height: calc(var(--size-4-9) + var(--size-4-4) + 2px)',
    );
    expect(declarationsFor('.abyss-cal-nav-right')).toContain(
      'margin-block: min(0px, (var(--abyss-toolbar-control-size) - 44px) / 2)',
    );
    expect(declarationsFor('.abyss-cal-nav')).toContain('row-gap: var(--size-4-4)');
    for (const control of [
      '.abyss-center-controls select[aria-label]',
      '.abyss-projects-table button.abyss-project-status-filter',
      '.abyss-project-tasks button.abyss-project-back',
    ]) {
      expect(declarationsFor(`body.is-mobile ${control}`), control).toContain(
        'block-size: var(--abyss-toolbar-control-size)',
      );
    }
  });

  it('dresses standalone phone and tablet controls as switcher cells', () => {
    const selector =
      'body.is-mobile .abyss-panel-view :is(.abyss-view-state-btn, button.abyss-compact-pane-button)';
    const rule = declarationsFor(selector);
    expect(rule).toContain('border: 0');
    expect(rule).toContain('border-radius: 8px');
    expect(rule).toContain('background: var(--background-modifier-border)');
    expect(rule).not.toContain('color:');
    expect(declarationsFor(`${selector}:hover`)).toContain(
      'background: var(--background-modifier-hover)',
    );
    expect(declarationsFor('body.is-mobile .abyss-panel-view .abyss-center-search')).toContain(
      'border-radius: 8px',
    );
    // The tray the family copies (its :is() list is expanded for these assertions).
    expect(declarationsFor('.abyss-cal-view-switcher')).toContain('border-radius: 8px');
    // The search field takes the tray fill too, so light theme does not paint it lighter than the
    // cells beside it; focus keeps its accent edge.
    const search = declarationsFor('body.is-mobile .abyss-panel-view .abyss-center-search');
    expect(search).toContain('background: var(--background-modifier-border)');
    expect(search).toContain('border-color: var(--background-modifier-border)');
    expect(
      declarationsFor('body.is-mobile .abyss-panel-view .abyss-center-search:focus'),
    ).toContain('border-color: var(--interactive-accent)');
    expect(declarationsFor('.abyss-center-header')).toContain(
      'padding: var(--size-4-2) var(--size-4-4)',
    );
    const topInset = 'padding-top: calc(var(--size-4-2) + min(var(--abyss-shell-top-inset), 5px))';
    expect(
      declarationsFor(
        '.abyss-layout--tasks > .abyss-center-shell > .abyss-center > .abyss-center-header',
      ).replaceAll(/\s+/gu, ''),
    ).toContain(topInset.replaceAll(/\s+/gu, ''));
  });

  it('paints the picker options as switcher cells on every platform', () => {
    const month = '.abyss-month-picker button.abyss-month-picker-btn';
    const year = '.abyss-year-picker button.abyss-year-picker-btn';
    for (const cell of [month, year]) {
      const rule = declarationsFor(cell);
      expect(rule, cell).toContain('background: var(--background-modifier-border)');
      expect(rule, cell).toContain('box-shadow: none');
      expect(declarationsFor(`${cell}:hover`), cell).toContain(
        'background: var(--background-modifier-hover)',
      );
      expect(declarationsFor(`${cell}.is-active`), cell).toContain(
        'background: var(--interactive-accent)',
      );
    }
    expect(declarationsFor('.abyss-month-picker-btn')).toBe('');
  });

  it('keeps the Android tablet panes above the system gesture bar', () => {
    expect(declarationsFor('body.is-android.is-tablet .abyss-panel-view')).toContain(
      '--abyss-shell-bottom-inset: var(--safe-area-inset-bottom, env(safe-area-inset-bottom))',
    );
    for (const pane of ['.abyss-rail', '.abyss-left', '.abyss-center-shell', '.abyss-right']) {
      expect(declarationsFor(`body.is-android.is-tablet .abyss-layout > ${pane}`), pane).toContain(
        'padding-block-end: var(--abyss-shell-bottom-inset)',
      );
    }
  });

  it('reserves the phone navigation inset from the host variable', () => {
    expect(declarationsFor('.abyss-panel-view')).toContain('--abyss-shell-bottom-inset: 0px');
    expect(declarationsFor('body.is-phone .abyss-panel-view')).toContain(
      '--abyss-shell-bottom-inset: max(0px, var(--view-bottom-spacing, 0px))',
    );
    expect(declarationsFor('body.is-phone .abyss-panel-view.abyss-panel-view--keyboard')).toContain(
      '--abyss-shell-bottom-inset: 0px',
    );
    for (const pane of ['.abyss-rail', '.abyss-left', '.abyss-center-shell', '.abyss-right']) {
      expect(declarationsFor(`body.is-phone .abyss-layout > ${pane}`), pane).toContain(
        'padding-block-end: var(--abyss-shell-bottom-inset)',
      );
    }
  });

  it('keeps canonical agenda card geometry and separates scrolling from bottom capture', () => {
    expect(declarationsFor('.abyss-calendar-agenda')).toContain('overflow: hidden');
    expect(declarationsFor('.abyss-calendar-agenda-list')).toContain('overflow: auto');
    expect(declarationsFor('.abyss-calendar-agenda button')).toBe('');
    expect(declarationsFor('.abyss-calendar-compact .abyss-status-marker')).toBe('');
    expect(declarationsFor('.abyss-calendar-compact .abyss-calendar-agenda-item')).toBe('');
    expect(
      declarationsFor(".abyss-calendar-compact :is(button, [tabindex='0']):focus-visible"),
    ).toBe('');
  });

  it('leaves agenda bottom clearance with the existing shell and keyboard inset owner', () => {
    const agenda = declarationsFor('.abyss-calendar-agenda');
    expect(agenda).toContain('padding: 0');
    expect(agenda).not.toContain('safe-area-inset-bottom');
    expect(agenda).not.toContain('--abyss-shell-bottom-inset');
    expect(declarationsFor('body.is-phone .abyss-layout > .abyss-center-shell')).toContain(
      'padding-block-end: var(--abyss-shell-bottom-inset)',
    );
    expect(declarationsFor('body.is-phone .abyss-panel-view.abyss-panel-view--keyboard')).toContain(
      '--abyss-shell-bottom-inset: 0px',
    );
  });

  it('keeps a usable title track under the observed 292px center metadata pressure', () => {
    const center = declarationsFor('.abyss-center');
    const compact = atRuleBlock('@container abyss-task-list (max-width: 28rem)');
    const mainRow = declarationsForSource(compact, '.abyss-task-card .abyss-task-card-main-row');
    const mainRowWithDelete = declarationsForSource(
      compact,
      '.abyss-task-card-main-row--has-delete',
    );
    const metadata = declarationsForSource(
      compact,
      '.abyss-task-card-main-row > .abyss-task-meta-right',
    );
    const sourceNote = declarationsForSource(compact, '.abyss-task-source-note');

    expect(center).toContain('container-type: inline-size');
    expect(center).toContain('container-name: abyss-task-list');
    expect(mainRow).toContain('display: grid');
    expect(mainRow).toContain(
      'grid-template-columns: var(--abyss-task-card-marker-size) minmax(0, 1fr)',
    );
    expect(mainRow).not.toContain('minmax(0, 1fr) 24px');
    expect(mainRowWithDelete).toContain(
      'grid-template-columns: var(--abyss-task-card-marker-size) minmax(0, 1fr) 24px',
    );
    expect(metadata).toContain('grid-column: 2 / -1');
    expect(metadata).toContain('grid-row: 2');
    expect(sourceNote).toContain('white-space: nowrap');
  });

  it('starts the narrow metadata row at the title text edge on every device', () => {
    const compact = atRuleBlock('@container abyss-task-list (max-width: 28rem)');
    const metadata = declarationsForSource(
      compact,
      '.abyss-task-card-main-row > .abyss-task-meta-right',
    );

    expect(metadata).toContain('grid-row: 2');
    expect(metadata).toContain('justify-content: flex-start');
  });

  it('keeps a mounted delete button visible without a card-hover reveal rule', () => {
    const deleteButton = declarationsFor('.abyss-task-delete-btn');

    expect(deleteButton).not.toContain('opacity: 0');
    expect(declarationsFor('.abyss-task-card:hover .abyss-task-delete-btn')).toBe('');
  });

  it('uses the same body and metadata columns for blocked and plain cards', () => {
    const compact = atRuleBlock('@container abyss-task-list (max-width: 28rem)');
    expect(declarationsForSource(compact, '.abyss-task-body')).toContain('grid-column: 2;');
    expect(
      declarationsForSource(compact, '.abyss-task-card-main-row > .abyss-task-meta-right'),
    ).toContain('grid-column: 2 / -1;');
    expect(declarationsForSource(compact, '.abyss-task-card-main-row--has-dep')).toBe('');
    expect(
      declarationsForSource(compact, '.abyss-task-card-main-row--has-dep > .abyss-task-body'),
    ).toBe('');
  });

  it('keeps hover and selection states paint-only so controls do not shift', () => {
    const paintBySelector = new Map([
      ['.abyss-task-card:hover', 'background:'],
      ['.abyss-task-card.is-selected', 'background:'],
      ['.abyss-task-card.abyss-multi-selected', 'box-shadow:'],
    ]);
    for (const [selector, paint] of paintBySelector) {
      const declarations = cssDeclarationsFor(css, selector);
      expect(declarations).toContain(paint);
      expect(declarations).not.toMatch(/(?:^|\s)(?:border|padding|margin|height|width)\s*:/u);
    }

    const keyboardFocus = declarationsFor('.abyss-task-card:focus-visible');
    expect(keyboardFocus).toContain('outline:');
    expect(keyboardFocus).toContain('outline-offset:');
    expect(keyboardFocus).not.toMatch(/(?:^|\s)(?:border|padding|margin|height|width)\s*:/u);
  });

  it('requires an exact selector arm for grouped paint-state rules', () => {
    const selected = '.abyss-task-card.is-selected';
    const lookalikeRules = `
      ${selected}-child,
      .scope ${selected} { background: var(--background-modifier-active-hover); }
    `;

    expect(cssDeclarationsFor(lookalikeRules, selected)).toBe('');
  });

  it('separates and vertically centers date and time icons from their labels', () => {
    const dateTimePart = declarationsFor('.abyss-task-date-part,\n.abyss-task-time-part');
    const dateIcon = declarationsFor('.abyss-date-icon');
    const dateIconSvg = declarationsFor('.abyss-date-icon svg');

    expect(dateTimePart).toContain('display: inline-flex');
    expect(dateTimePart).toContain('align-items: center');
    expect(dateTimePart).toContain('gap:');
    expect(dateIcon).toContain('justify-content: center');
    expect(dateIcon).toContain('line-height: 0');
    expect(dateIconSvg).toContain('display: block');
  });

  it('lifts the stopwatch of the time badge onto the axis of the digits beside it', () => {
    // The crown of the lucide timer takes the top of its box, which leaves the circle a pixel
    // under every other glyph in the row.
    expect(declarationsFor('.abyss-task-time-badge svg')).toContain('transform: translateY(-1px)');
  });

  it('underlines clickable center-panel tags on hover', () => {
    const tagHover = declarationsFor('.abyss-center .abyss-task-tag:hover');

    expect(tagHover).toContain('text-decoration: underline');
    expect(tagHover).toContain('text-underline-offset:');
  });
});

describe('Shared popover styles', () => {
  it('lets the anchored popover position the month and year pickers', () => {
    for (const picker of ['.abyss-month-picker', '.abyss-year-picker']) {
      const rule = declarationsFor(picker);
      expect(rule, picker).not.toContain('position:');
      expect(rule, picker).not.toContain('top:');
      expect(rule, picker).not.toContain('z-index:');
      expect(rule, picker).toContain('display: grid');
    }
    expect(declarationsFor('.abyss-popover-anchored')).toContain('position: absolute');
  });

  it('base popover sizing uses scalable units', () => {
    const popover = declarationsFor('.abyss-popover');

    expect(popover).toContain('border-radius: 0.5rem');
    expect(popover).toContain('padding: 0.5rem');
    expect(popover).toContain('min-width: 10rem');
    expect(popover).toContain('box-shadow: var(--shadow-s, none)');
  });

  it('priority popover follows the view-state menu surface and option rhythm', () => {
    const priorityPopover = declarationsFor('.abyss-priority-popover');
    const priorityOption = declarationsFor('.abyss-priority-option');
    const priorityOptionFlag = declarationsFor('.abyss-priority-option-flag');
    const priorityOptionCheck = declarationsFor('.abyss-priority-option-check');

    expect(priorityPopover).not.toContain('min-inline-size');
    expect(priorityPopover).toContain('min-width: 0');
    expect(priorityPopover).toContain('display: grid');
    expect(priorityPopover).toContain('inline-size: max-content');
    expect(priorityPopover).toContain(
      'max-inline-size: calc(100% - (var(--abyss-popover-edge-gap, 0.5rem) * 2))',
    );
    expect(priorityPopover).toContain('padding: 0');
    expect(priorityPopover).toContain('border-radius: 0.5rem');
    expect(priorityPopover).toContain('border: 0');
    expect(priorityPopover).toContain('overflow: hidden');
    expect(priorityPopover).toContain('box-shadow: var(--shadow-s, none)');
    expect(priorityOption).toContain('grid-template-columns: 0.8em 0.9em max-content');
    expect(priorityOption).toContain('justify-content: start');
    expect(priorityOption).toContain('gap: 0 0.35em');
    expect(priorityOption).not.toContain('column-gap');
    expect(priorityOption).toContain('padding: 0.5em 0.65em 0.5em 0.45em');
    expect(priorityOptionFlag).toContain('width: 0.9em');
    expect(priorityOptionFlag).toContain('justify-content: center');
    expect(priorityOptionCheck).toContain('width: 0.8em');
    expect(priorityOptionCheck).not.toContain('margin-left: auto');
  });

  it('uses the date fields directly and keeps the task menu readable', () => {
    const context = declarationsFor('.abyss-context-menu');
    expect(css).not.toContain('.abyss-add-date-menu');
    expect(context).toContain('min-width: 140px');
  });

  it('date and time popovers use the shared compact anchored surface', () => {
    const dateTimePopover = declarationsFor('.abyss-date-popover,\n.abyss-time-popover');
    const inputRow = declarationsFor('.abyss-popover-input-row');
    const dateTimeInput = declarationsFor(
      '.abyss-date-input,\n.abyss-time-input,\n.abyss-duration-input',
    );
    const dateTimeInputOverride = declarationsFor(
      '.abyss-date-popover .abyss-date-input,\n.abyss-time-popover .abyss-time-input',
    );

    expect(dateTimePopover).toContain('border: 0');
    expect(dateTimePopover).toContain('box-shadow: var(--shadow-s, none)');
    expect(dateTimePopover).toContain('border-radius: 0.5rem');
    expect(inputRow).toContain('height: 2rem');
    expect(inputRow).toContain('gap: 0.5rem');
    expect(inputRow).toContain('align-items: center');
    expect(dateTimeInput).toContain('border-radius: 0.375rem');
    expect(dateTimeInput).toContain('height: 100%');
    expect(dateTimeInput).toContain('padding: 0 0.5rem');
    expect(dateTimeInput).toContain('border: 1px solid var(--background-modifier-border)');
    expect(dateTimeInput).toContain('background: transparent');
    expect(dateTimeInputOverride).toContain('border: 1px solid var(--background-modifier-border)');
    expect(dateTimeInputOverride).toContain('background: transparent');
    expect(dateTimeInputOverride).toContain('box-shadow: none');
  });

  it('priority colors follow Obsidian theme variables', () => {
    const panel = declarationsFor('.abyss-panel-view');

    expect(panel).toContain('--abyss-priority-a: var(--color-red)');
    expect(panel).toContain('--abyss-priority-b: var(--color-orange)');
    expect(panel).toContain('--abyss-priority-c: var(--color-yellow)');
    expect(panel).toContain('--abyss-priority-e: var(--color-blue)');
    expect(panel).toContain('--abyss-priority-f: var(--color-purple)');
    expect(panel).not.toContain('--abyss-priority-b: var(--color-red)');
    expect(panel).not.toMatch(/--abyss-priority-[a-f]:\s*#[0-9a-f]/iu);
    expect(panel).not.toContain('--abyss-priority-e: #66a3ff');
    expect(panel).not.toContain('--abyss-priority-f: #2255cc');
  });

  it('date urgency colors are independent from priority menu colors', () => {
    const panel = declarationsFor('.abyss-panel-view');
    const overdueDate = declarationsFor('.abyss-task-date.is-overdue');
    const tomorrowDate = declarationsFor('.abyss-task-date.is-tomorrow');

    expect(panel).toContain('--abyss-date-overdue: var(--color-red)');
    expect(declarationsFor('.abyss-modal')).toContain('--abyss-date-overdue: var(--color-red)');
    expect(panel).toContain('--abyss-date-tomorrow: var(--color-orange)');
    expect(overdueDate).toContain('color: var(--abyss-date-overdue)');
    expect(tomorrowDate).toContain('color: var(--abyss-date-tomorrow)');
    expect(overdueDate).not.toContain('var(--abyss-priority-b)');
    expect(tomorrowDate).not.toContain('var(--abyss-priority-c)');
  });
});

describe('Panel hierarchy styles', () => {
  it('uses section spacing without decorative divider rules', () => {
    const adjacentRightSections = declarationsFor('.abyss-right-section + .abyss-right-section');

    expect(css).not.toContain('.abyss-left-divider');
    expect(css).not.toContain('.abyss-right-divider');
    expect(adjacentRightSections).toContain('margin-top: var(--size-4-2)');
    expect(adjacentRightSections).not.toContain('border');
  });

  it('keeps every left panel count clear of its name, as the tag group header does', () => {
    const row = declarationsFor('.abyss-left-item');

    // The gap only holds a name that fills the row off its count; a row with room to spare
    // spreads its two parts apart as before.
    expect(row).toContain('gap: var(--size-2-3)');
    expect(row).toContain('justify-content: space-between');
    expect(declarationsFor('.abyss-tag-group-header')).toContain('gap: var(--size-2-3)');
    expect(declarationsFor('.abyss-left-item-left')).toContain('min-width: 0');
    expect(declarationsFor('.abyss-left-label')).toContain('text-overflow: ellipsis');
    expect(declarationsFor('.abyss-left-count')).toContain('flex-shrink: 0');
  });
});

it('keeps the smaller nested search header on the shared responsive tracks', () => {
  const nested = declarationsFor('.abyss-task-card .abyss-search-context .abyss-subtask-row');
  expect(nested).toContain(
    '--abyss-task-card-title-line: calc(var(--font-ui-small) * var(--line-height-tight))',
  );
  expect(nested).toContain('align-items: baseline');
  expect(declarationsFor('.abyss-search-context .abyss-task-body')).toContain('flex: 1 1 auto');
  expect(declarationsFor('.abyss-search-context .abyss-subtask-title-row')).toContain(
    'line-height: var(--line-height-tight)',
  );
  const compact = atRuleBlock('@container abyss-task-list (max-width: 28rem)');
  expect(declarationsForSource(compact, '.abyss-task-card .abyss-task-card-main-row')).toContain(
    'display: grid',
  );
  expect(
    declarationsForSource(compact, '.abyss-task-card-main-row > .abyss-task-meta-right'),
  ).toContain('justify-content: flex-start');
  expect(declarationsFor('.abyss-task-meta-right')).toContain('flex-wrap: wrap');
});

it('keeps every selected description window visible with compact Markdown block spacing', () => {
  const excerpt = declarationsFor('.abyss-task-card .abyss-search-context .abyss-task-desc');
  expect(excerpt).not.toContain('line-clamp:');
  expect(excerpt).not.toContain('overflow: hidden');
  expect(excerpt).not.toContain('max-height:');
  expect(declarationsFor('.abyss-right-desc-view')).toContain('white-space: normal');
  expect(declarationsFor('.abyss-right-desc-view .abyss-md p')).toContain(
    'margin-block: var(--size-2-2)',
  );
  expect(declarationsFor('.abyss-right-desc-view .abyss-md > :first-child')).toContain(
    'margin-top: 0',
  );
  expect(declarationsFor('.abyss-right-desc-view .abyss-md > :last-child')).toContain(
    'margin-bottom: 0',
  );
  expect(declarationsFor('.abyss-right-desc-view .abyss-md li > p')).toContain('margin-block: 0');
  expect(declarationsFor('.abyss-right-desc-view .abyss-md pre')).toContain(
    'white-space: pre-wrap',
  );
});

it('uses compact logical list gutters inside descriptions only', () => {
  for (const surface of [
    '.abyss-right-desc-view',
    '.abyss-search-context .abyss-task-desc',
    '.abyss-command-tree .abyss-task-desc',
  ]) {
    for (const list of ['ol', 'ul']) {
      const selector = surface === '.abyss-right-desc-view' ? list : ':is(ol, ul)';
      const rule = declarationsFor(`${surface} .abyss-md ${selector}`);
      expect(rule).toContain('padding-inline-start: 2em');
      expect(rule).toContain('margin-inline: 0');
    }
  }
});
