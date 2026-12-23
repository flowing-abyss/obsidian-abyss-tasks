import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import * as http from 'node:http';
import { expect, it } from 'vitest';
import * as z from 'zod/v4';
import { AppState } from '../src/app/AppState';
import { listenMcp } from '../src/mcp/http';
import { createAbyssMcp } from '../src/mcp/server';
import { expectDefined, useRealMoment } from './helpers';
import { mcpHarness } from './support/mcpHarness';

useRealMoment();
it('discovers the task and project tools and skill over HTTP and uses the public API through two independent clients', async () => {
  const { plugin, open } = await mcpHarness({
    'Tasks.md': '- [ ] Read #reading',
    'Tree.md': '- [ ] Plan\n  - [ ] Read\n  - [ ] Read',
    'Other.md': '- [ ] Prepare\n- [ ] Publish\n',
  });
  let journal: unknown;
  const handler = await createAbyssMcp(
    open,
    {
      load: () => journal,
      store: (x) => {
        journal = x;
      },
    },
    '1.0.0',
    plugin['activeTaskContext'].read,
  );
  const server = await listenMcp(http, 0, {
    secret: () => undefined,
    handler: handler.fetch,
    onError: (err) => {
      throw err;
    },
  });
  const clients = [
    new Client({ name: 'one', version: '1' }),
    new Client({ name: 'two', version: '1' }),
  ] as const;
  const [a, b] = clients;
  try {
    await Promise.all(
      clients.map((c) => c.connect(new StreamableHTTPClientTransport(new URL(server.url)))),
    );
    const list = await a.listTools();
    expect(list.tools.map((t) => t.name).sort((a, b) => a.localeCompare(b))).toEqual([
      'create_projects',
      'create_tasks',
      'find_projects',
      'find_tasks',
      'get_active_context',
      'get_tasks',
      'update_projects',
      'update_tasks',
    ]);
    expect(list.tools.every((t) => t.outputSchema?.['type'] === 'object')).toBe(true);
    const skill = await a.readResource({ uri: 'skill://abyss-tasks/SKILL.md' });
    expect(skill.contents[0]).toMatchObject({
      text: expect.stringContaining('schemaOnly') as unknown,
    });
    expect(skill.contents[0]).toMatchObject({
      text: expect.stringContaining('include:["dependencies"]') as unknown,
    });
    const active = list.tools.find((t) => t.name === 'get_active_context');
    expect(active?.annotations?.readOnlyHint).toBe(true);
    expect(a.getInstructions()).toContain('get_active_context');
    expect(skill.contents[0]).toMatchObject({
      text: expect.stringContaining('get_active_context') as unknown,
    });
    const context = { name: 'get_active_context', arguments: {} };
    expect((await a.callTool(context)).structuredContent).toMatchObject({ status: 'none' });
    const state = new AppState(plugin['activeTaskContext']);
    const root = expectDefined(plugin.queries.list({ filePath: 'Tree.md' })[0]);
    state.set('taskStack', [root, expectDefined(root.subtasks[1])]);
    const selected = (await a.callTool(context)).structuredContent;
    expect(selected).toMatchObject({
      status: 'active',
      task: { title: 'Read', path: 'Tree.md', line: 3 },
    });
    const {
      task: { ref, parent },
    } = z
      .object({
        task: z.object({ ref: z.string(), parent: z.string() }),
      })
      .parse(selected);
    expect(
      (await b.callTool({ name: 'get_tasks', arguments: { refs: [ref, parent] } }))
        .structuredContent,
    ).toMatchObject({ tasks: [{ title: 'Read' }, { title: 'Plan' }] });
    const edit = {
      name: 'update_tasks',
      arguments: {
        key: 'child',
        changes: [{ target: ref, set: { title: 'Reviewed' } }],
      },
    };
    expect((await b.callTool(edit)).structuredContent).toMatchObject({ changed: 1 });
    expect((await a.callTool(context)).structuredContent).toMatchObject({
      status: 'active',
      task: { title: 'Reviewed', line: 3 },
    });
    expect(
      (await a.callTool({ ...edit, arguments: { ...edit.arguments, key: 'old-child' } })).isError,
    ).toBe(true);
    const update = list.tools.find((t) => t.name === 'update_tasks');
    expect(update?.inputSchema.properties).toHaveProperty('dependencies');
    expect(update?.description).toContain('fresh dependent refs');
    for (const option of [{ fields: 'all' }, { matchScope: 'node' }]) {
      const error = await a.callTool({ name: 'find_tasks', arguments: { inbox: true, ...option } });
      expect(error).toMatchObject({
        isError: true,
        structuredContent: { code: 'INVALID_ARGUMENT', requires: 'query' },
      });
    }
    const tasks = await a.callTool({ name: 'find_tasks', arguments: { path: 'Other.md' } });
    const [blocker, dependent] = z
      .object({ tasks: z.array(z.object({ ref: z.string() })) })
      .parse(tasks.structuredContent)
      .tasks.map((t) => t.ref);
    const dependencies = { add: [{ blocker, dependent }] };
    const changes = [{ target: blocker, set: { status: 'done' } }];
    for (const invalid of [
      {},
      { dependencies, changes },
      { changes, expectedGeneration: 1 },
      { dependencies: {} },
      { dependencies: { add: [], remove: [] } },
      { add: dependencies.add },
      { dependencies: { add: dependencies.add, changes } },
    ]) {
      const bad = await b.callTool({
        name: 'update_tasks',
        arguments: { key: 'wire', ...invalid },
      });
      expect(bad.isError).toBe(true);
    }
    const change = {
      name: 'update_tasks',
      arguments: { key: 'wire', dependencies },
    };
    const dry = await b.callTool({ ...change, arguments: { ...change.arguments, dryRun: true } });
    expect(dry.structuredContent).toMatchObject({
      outcome: 'preview',
      add: [
        {
          blocker: { title: 'Prepare', ref: blocker },
          dependent: { title: 'Publish', ref: dependent },
        },
      ],
    });
    const { expectedGeneration } = z
      .object({ expectedGeneration: z.number() })
      .parse(dry.structuredContent);
    const read = { name: 'get_tasks', arguments: { refs: [dependent], include: ['dependencies'] } };
    expect((await a.callTool(read)).structuredContent).toMatchObject({
      generation: expectedGeneration,
      tasks: [{ dependencies: { blockedBy: [] } }],
    });
    expect(
      (
        await b.callTool({
          ...change,
          arguments: { ...change.arguments, expectedGeneration: expectedGeneration + 1 },
        })
      ).structuredContent,
    ).toMatchObject({ code: 'STALE_REF' });
    const commit = { ...change, arguments: { ...change.arguments, expectedGeneration } };
    const saved = (await b.callTool(commit)).structuredContent;
    expect(saved).toMatchObject({ outcome: 'changed', changed: 1, tasks: [{ title: 'Publish' }] });
    const {
      tasks: [fresh],
    } = z.object({ tasks: z.tuple([z.object({ ref: z.string() })]) }).parse(saved);
    expect(fresh.ref).not.toBe(dependent);
    const freshRead = await a.callTool({
      name: 'get_tasks',
      arguments: { refs: [fresh.ref], include: ['dependencies'] },
    });
    expect(freshRead.structuredContent).toMatchObject({
      tasks: [{ dependencies: { blockedBy: [{ title: 'Prepare', state: 'active' }] } }],
    });
    const replay = (await a.callTool(commit)).structuredContent;
    expect(replay).toMatchObject({ outcome: 'changed', changed: 1 });
    expect(replay).not.toHaveProperty('tasks');
    expect((await a.callTool(read)).isError).toBe(true);
    expect(
      (await a.callTool({ name: 'update_tasks', arguments: { key: 'wire', changes } }))
        .structuredContent,
    ).toMatchObject({ code: 'KEY_CONFLICT' });
    const result = await b.callTool({ name: 'find_tasks', arguments: { path: 'Tasks.md' } });
    expect(result.structuredContent).toMatchObject({
      tasks: [{ title: expect.stringContaining('Read') as unknown }],
    });
    const [target] = z
      .object({ tasks: z.array(z.object({ ref: z.string() })) })
      .parse(result.structuredContent).tasks;
    const edits = await Promise.all(
      clients.map((client, i) =>
        client.callTool({
          name: 'update_tasks',
          arguments: {
            key: `rename-${String(i)}`,
            changes: [{ target: target?.ref, set: { title: `Title ${String(i)}` } }],
          },
        }),
      ),
    );
    expect(edits.filter((e) => e.isError !== true)).toHaveLength(1);
    expect(edits.find((e) => e.isError === true)?.structuredContent).toMatchObject({
      code: 'STALE_REF',
    });
    const create = {
      name: 'create_projects',
      arguments: { key: 'op-one', items: [{ name: 'One' }] },
    };
    const results = await Promise.all([a.callTool(create), b.callTool(create)]);
    for (const r of results) expect(r.structuredContent).toMatchObject({ changed: 1 });
    expect(
      (await a.callTool({ name: 'find_projects', arguments: {} })).structuredContent,
    ).toMatchObject({ projects: [{ name: 'One' }] });
    const bad = await b.callTool({
      name: 'create_projects',
      arguments: { key: 'op-two', items: [{ name: 'No', statusId: 'bad' }] },
    });
    expect(bad).toMatchObject({
      isError: true,
      structuredContent: { code: 'INVALID_STATUS', allowed: expect.any(Array) as unknown },
    });
    const response = await globalThis.fetch(server.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'older', version: '1' },
          capabilities: {},
        },
      }),
    });
    expect(await response.text()).toContain('abyss-tasks');
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    server.close();
    await handler.close();
    plugin.onunload();
  }
});
