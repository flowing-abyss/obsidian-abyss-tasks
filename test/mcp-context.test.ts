import { describe, expect, it } from 'vitest';
import { McpContext } from '../src/mcp/context';
import { publicApiHarness } from './support/publicApiHarness';

describe('MCP references', () => {
  it('only accepts issued handles of the requested kind and expires them', async () => {
    const h = await publicApiHarness({});
    try {
      let now = 0;
      const ctx = new McpContext(h.client(), () => h.client(), new AbortController().signal, {
        refs: new Map(),
        weight: 0,
        now: () => now,
      });
      expect(() => ctx.getTask('t_unknown')).toThrow();
      const ref = ctx.save('c', { owner: 'some-task' });
      expect(ctx.load(ref, 'c')).toEqual({ owner: 'some-task' });
      expect(() => ctx.getTask(ref)).toThrow();
      now = 900000;
      expect(() => ctx.load(ref, 'c')).toThrow();
    } finally {
      h.dispose();
    }
  });
});
