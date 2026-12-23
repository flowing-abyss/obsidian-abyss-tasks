import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { generateText, jsonSchema, stepCountIs, tool, type JSONSchema7 } from 'ai';
import { mkdir, writeFile } from 'node:fs/promises';
import * as http from 'node:http';
import { expect, it, vi } from 'vitest';
import * as z from 'zod/v4';
import { AppState } from '../../src/app/AppState';
import { checked } from '../../src/mcp/context';
import { listenMcp } from '../../src/mcp/http';
import { createAbyssMcp } from '../../src/mcp/server';
import { createMiniSearchTaskEngine } from '../../src/tasks/infrastructure/search/MiniSearchTaskEngine';
import { TaskSearchRuntime } from '../../src/tasks/infrastructure/search/TaskSearchRuntime';
import * as taskSearch from '../../src/tasks/infrastructure/search/TaskSearchService';
import {
  SubscriptionEvaluationFailure,
  subscriptionModel,
} from '../../tooling/command-subscription.mjs';
import { parseOptions } from '../../tooling/mcp-eval.mjs';
import { RequestBudget } from '../command-live/safety';
import { expectDefined, useRealMoment } from '../helpers';
import { mcpHarness } from '../support/mcpHarness';
import {
  assess,
  confirmedDependencyWrite,
  foundDeadline,
  foundDependency,
  selectCases,
  type Call,
  type Scenario,
  type ToolEvent,
} from './scenarios';

import { WriteScope } from './writeScope';

useRealMoment();
const options = parseOptions(
  z.array(z.string()).parse(JSON.parse(process.env['MCP_EVAL_ARGS'] ?? '[]')),
);
const budget = new RequestBudget(options.maxRequests);
const selected = selectCases(options.cases);
const out = `docs/mcp-eval/${crypto.randomUUID()}`;

async function fixture(scenario: Scenario) {
  const Search = taskSearch.TaskSearchService;
  const factory = vi.spyOn(taskSearch, 'TaskSearchService').mockImplementation(
    class extends Search {
      constructor(settings: ConstructorParameters<typeof Search>[0]) {
        super({
          ...settings,
          createBackend: async () =>
            new TaskSearchRuntime(createMiniSearchTaskEngine(settings.segment)),
        });
      }
    },
  );
  try {
    const host = await mcpHarness({ ...scenario.files });
    Object.assign(host.plugin.settings.inbox, {
      mode: 'tag',
      tag: 'inbox',
      removeTagOnAssign: true,
    });
    host.plugin.settings.taskLifecycle.addCompletionDate = false;
    await host.plugin.saveSettings();
    if (scenario.id === 'active-context') {
      const root = expectDefined(host.plugin.queries.list()[0]);
      const state = new AppState(host.plugin['activeTaskContext']);
      state.set('taskStack', [root, expectDefined(root.subtasks[1])]);
    }
    return host;
  } finally {
    factory.mockRestore();
  }
}

function recordEvidence(event: ToolEvent, id: string, output: unknown) {
  if (id === 'search' && ['find_tasks', 'get_tasks'].includes(event.name))
    event.deadlineFound = foundDeadline(output);
  if (id === 'active-context' && event.name === 'get_active_context') {
    const read = z.object({ status: z.literal('active'), task: z.unknown() }).safeParse(output);
    event.deadlineFound = read.success && foundDeadline({ tasks: [read.data.task] });
  }
  if (!id.startsWith('dependency-')) return;
  if (event.name === 'get_tasks') event.dependencyFound = foundDependency(output);
  if (event.write)
    event.dependencySaved = confirmedDependencyWrite(output, id === 'dependency-reverse');
}

function caller(client: Client, scenario: Scenario, calls: ToolEvent[]): Call {
  const scope = new WriteScope(scenario);
  return async (name, input) => {
    const start = performance.now();
    const write = /^(?:update|create)_/u.test(name) && input['dryRun'] !== true;
    const event: ToolEvent = { name, write };
    calls.push(event);
    if (write && !scope.admit(name, input)) {
      event.blocked = true;
      return { error: 'Outside the scope of the request.' };
    }
    const result = await client.callTool({ name, arguments: input });
    event.ms = Math.round(performance.now() - start);
    event.error = result.isError === true;
    recordEvidence(event, scenario.id, result.structuredContent);
    if (!event.error) scope.observe(input, result.structuredContent);
    return result.structuredContent ?? result.content;
  };
}

async function runAgent(client: Client, scenario: Scenario, call: Call) {
  const { tools } = await client.listTools();
  expect(tools).toHaveLength(8);
  let system = client.getInstructions() ?? '';
  if (options.skill) {
    const skill = await client.readResource({ uri: 'skill://abyss-tasks/SKILL.md' });
    system += `\n${z.object({ text: z.string() }).parse(skill.contents[0]).text}`;
  }
  if (options.provider === 'offline') return { answer: await scenario.scripted(call) };
  const toolset = Object.fromEntries(
    tools.map((t) => [
      t.name,
      tool({
        description: t.description ?? '',
        inputSchema: jsonSchema<Record<string, unknown>>(t.inputSchema as JSONSchema7),
        execute: async (args) => call(t.name, args),
      }),
    ]),
  );
  const result = await generateText({
    model: subscriptionModel(options.model, budget),
    tools: toolset,
    instructions: system,
    prompt: scenario.prompt,
    maxRetries: 0,
    stopWhen: stepCountIs(8),
  });
  const { inputTokens, outputTokens, totalTokens } = result.usage;
  return { answer: result.text, usage: { inputTokens, outputTokens, totalTokens } };
}

async function evaluate(scenario: Scenario) {
  const { app, plugin, open, ctx } = await fixture(scenario);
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
    onError: (e) => {
      throw e;
    },
  });
  const client = new Client({ name: 'mcp-eval', version: '1' });
  const calls: ToolEvent[] = [];
  const start = performance.now();
  const before = budget.used;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
    let result: Awaited<ReturnType<typeof runAgent>> = { answer: '' };
    let failure: string | undefined;
    try {
      result = await runAgent(client, scenario, caller(client, scenario, calls));
    } catch (error) {
      if (options.provider === 'offline') throw error;
      if (error instanceof SubscriptionEvaluationFailure) failure = error.code;
      else failure = budget.interrupted ? 'budget' : 'agent';
    }
    const actual = Object.fromEntries(
      await Promise.all(
        app.vault.getMarkdownFiles().map(async (f) => [f.path, await app.vault.read(f)] as const),
      ),
    );
    const expected = { ...scenario.files, ...scenario.edits };
    const page = checked(await ctx.api.tasks.list({ inbox: true, limit: 500 }));
    if (page.nextCursor !== undefined) throw new Error('Incomplete Inbox readback');
    const inbox = page.items.map((t) => t.title);
    const verdict = assess({
      id: scenario.id,
      calls,
      actual,
      expected,
      answer: result.answer,
      inbox,
    });
    if (options.provider === 'offline' && !verdict.passed) expect.soft(actual).toEqual(expected);
    const report = {
      id: scenario.id,
      ...verdict,
      failure,
      calls,
      ms: Math.round(performance.now() - start),
      requests: budget.used - before,
      usage: result.usage,
      provider: options.provider,
      model: options.model,
      skill: options.skill,
    };
    process.stdout.write(`${JSON.stringify(report)}\n`);
    await writeFile(`${out}/${scenario.id}.json`, `${JSON.stringify(report, null, 2)}\n`, {
      flag: 'wx',
    });
    return report;
  } finally {
    await client.close();
    server.close();
    await handler.close();
    plugin.onunload();
  }
}

it('evaluates the selected synthetic MCP scenarios', async () => {
  await mkdir(out, { recursive: true });
  process.stdout.write(`MCP reports in ${out}\n`);
  const failed: string[] = [];
  for (const scenario of selected) {
    const report = await evaluate(scenario);
    if (!report.passed) failed.push(scenario.id);
    if (report.failure !== undefined) break;
  }
  expect(failed).toEqual([]);
});
