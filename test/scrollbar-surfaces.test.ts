import { afterEach, describe, expect, it, vi } from 'vitest';
import { openAnchoredPopover } from '../src/ui/anchoredPopover';
import { NoteSuggest } from '../src/ui/NoteSuggest';
import { ProjectPropertySuggest } from '../src/ui/ProjectPropertySuggest';
import { TagPickerModal } from '../src/ui/TagPickerModal';
import { createAppWithFiles, expectDefined } from './helpers';

afterEach(() => {
  document.body.empty();
});

describe('native suggestion scrollbar ownership', () => {
  it.each(['note', 'property'] as const)(
    'styles only the native host rendering a %s suggestion',
    async (kind) => {
      const app = await createAppWithFiles({ 'Note.md': '' });
      const input = document.body.createEl('input');
      const unrelated = document.body.createDiv({ cls: 'suggestion-container' });
      const owned = document.body.createDiv({ cls: 'suggestion-container' });
      const row = owned.createDiv({ cls: 'suggestion' }).createDiv({ cls: 'suggestion-item' });
      if (kind === 'note') {
        const suggest = new NoteSuggest(app, input, vi.fn());
        suggest.renderSuggestion(expectDefined(app.vault.getMarkdownFiles()[0]), row);
        suggest.close();
      } else {
        const suggest = new ProjectPropertySuggest({
          app,
          input,
          values: ['Selected value'],
          onPick: vi.fn(),
        });
        suggest.renderSuggestion(expectDefined(suggest.getSuggestions('')[0]), row);
        suggest.close();
      }
      expect(owned.matches('.abyss-scroll-root.abyss-scroll-surface')).toBe(true);
      expect(unrelated.matches('.abyss-scroll-root,.abyss-scroll-surface')).toBe(false);
      expect(document.body.matches('.abyss-scroll-root,.abyss-scroll-surface')).toBe(false);
    },
  );
});

it('marks a plugin tag picker as a scrollbar root and leaves a neighboring native dialog alone', async () => {
  const app = await createAppWithFiles({});
  const modal = new TagPickerModal(app, () => undefined, new Set(), new Set(), [], vi.fn());
  const native = document.body.createDiv({ cls: 'modal' });
  expect(modal.modalEl.matches('.abyss-scroll-root')).toBe(true);
  expect(native.matches('.abyss-scroll-root,.abyss-scroll-surface')).toBe(false);
});

it.each(['popover', 'suggestion'] as const)(
  'owns the detached %s and its scrolling list',
  (kind) => {
    const anchor = document.body.createEl('button');
    const popup = openAnchoredPopover({
      owner: document.body,
      anchor,
      boundary: document.body,
      preferred: 'below-start',
      cls: 'abyss-test-picker',
      ...(kind === 'suggestion' ? { appearance: kind } : {}),
      onClose: vi.fn(),
    });
    const list = popup.element.createDiv();
    try {
      expect(popup.element.classList.contains('abyss-scroll-root')).toBe(true);
      expect(list.closest('.abyss-scroll-root')).toBe(popup.element);
      expect(anchor.closest('.abyss-scroll-root')).toBeNull();
    } finally {
      popup.close();
    }
  },
);
