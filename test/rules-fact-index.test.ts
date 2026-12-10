import { expect, it } from 'vitest';
import { RuleFactIndex } from '../src/rules/RuleFactIndex';
import { publicApiHarness } from './support/publicApiHarness';

it('invalidates both ends of a removed cross-file blocker and leaves unrelated files outside a local batch', async () => {
  const h = await publicApiHarness({
    'Block.md': '- [ ] Design 🆔 plan 📅 2026-12-11',
    'Work.md': '- [ ] Implement ⛔ plan',
    'Other.md': '- [ ] Standalone',
  });
  try {
    const index = new RuleFactIndex(() => undefined);
    for (const path of ['Block.md', 'Work.md', 'Other.md'])
      index.replace(path, h.index.list({ filePath: path }));
    const touched = index.replace('Block.md', []);
    expect(touched.map((f) => f.filePath)).toContain('Work.md');
    expect(touched.map((f) => f.filePath)).not.toContain('Other.md');
    expect(
      index
        .all()
        .map((f) => f.filePath)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(['Other.md', 'Work.md']);
  } finally {
    h.dispose();
  }
});
