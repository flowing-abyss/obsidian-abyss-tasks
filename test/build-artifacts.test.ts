import * as autocomplete from '@codemirror/autocomplete';
import * as commands from '@codemirror/commands';
import * as language from '@codemirror/language';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import { tokenizer, tokTypes } from 'acorn';
import * as obsidian from 'obsidian';
import { Platform } from 'obsidian';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { embeddedText } from '../src/embeddedText';
import type TaskCalendarPlugin from '../src/main';
import { appWithFiles, expectDefined, useRealMoment } from './helpers';
import { CHILD_PROCESS_TIMEOUT_MS, TYPESCRIPT_PROGRAM_TIMEOUT_MS } from './support/timeouts';

const loadNodeTools = async () => {
  if (!Platform.isDesktop) throw new Error('Artifact tests require a desktop runtime');
  return Promise.all([
    import('node:child_process'),
    import('node:fs'),
    import('node:os'),
    import('node:path'),
    import('node:vm'),
    import('node:buffer'),
  ]);
};
const [
  { spawnSync },
  { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync },
  { tmpdir },
  path,
  { compileFunction },
  { Blob: RuntimeBlob },
] = await loadNodeTools();

useRealMoment();

const root = process.cwd();
const suffix = '_abyssPrivate';
const privateOwners = new Set([
  'CenterPanel',
  'RightPanel',
  'PanelView',
  // Host DOM and session controls are private to the mounted capture extension.
  'CommandModeSurface',
  'CalendarSettingsTab',
  'ObsidianTaskRepository',
  'TaskBlockEditor',
  'RecurrenceEditorController',
  'AnchoredRecurrenceEditorController',
  'LeftPanel',
  'TaskIndex',
  // Integration health exposes methods and immutable observations, never private source/listener state.
  'TaskIntegrationReadState',
  // Operation-owned lease fields are never reflected, serialized, or spread.
  'TaskStatusReadLeaseOwner',
  // Registry internals are accessed only through methods, never reflected, serialized, or spread.
  'TaskIdentityRegistry',
  // Session snapshots and public operations are the boundary; live turn/write state is not reflected or serialized.
  'CommandSession',
  'TaskCursorRegistry',
  // Client-owned plan/cursor state is accessed through methods, never reflection or spreading.
  'TaskContentApi',
  'TaskTreeReader',
  'TaskSearchReads',
  // Project registry state is accessed through methods and is never reflected or serialized.
  'ProjectReadRegistry',
  // Request records and admission tickets are never reflected, serialized, or spread from the owner.
  'TaskRequestRegistry',
  'MiniSearchTaskEngine',
  'TaskApplicationService',
  'TimeTrackingService',
  'TrackingTicker',
  'TaskModal',
  'TaskMoveRecoveryModal',
  'TaskArchiveRecoveryModal',
  'DatePickerLifecycle',
  'StatusPopoverLifecycle',
  'ViewOptionsPositioner',
  'LinkEditModal',
  'NoteSuggest',
  // CodeMirror calls the public plugin hooks. The suggestion session and timers stay local.
  'Suggestions',
  'VaultFileSuggestionSource',
  'ObsidianProjectProperties',
  'ProjectPropertySuggest',
  'ProjectStore',
  'SettingsValueCommit',
  'ProjectCellEditorLifecycle',
  'ProjectCellValuePicker',
  'ProjectCreationComposer',
  'ProjectCreationPresentation',
  'ProjectKanbanDragController',
  'TimelinePointerInteraction',
  'ProjectsPanel',
  'ProjectsKanbanView',
  'ProjectsTimelineView',
  'ProjectsTableToolbar',
  'ProjectsTableView',
  'ProjectMutationSession',
  'CalendarCommands',
  'CalendarMode',
  'CalendarNavigationBar',
  // Gesture owners keep DOM state behind methods; their instances are never serialized or spread.
  'CalendarPublicationHold',
  'TimedInteractionSession',
  'TouchDragActivation',
  'TimedPreviewRenderer',
  'TimedTargetResolver',
  'TimedBlockFocusRetention',
  // The keyboard queue exposes methods and hooks, never its mutable execution bookkeeping.
  'TimedBlockKeyboardQueue',
  // Calendar editing owners expose commands/projection; their mutable source and DOM state stays private.
  'CalendarEditQueue',
  'CalendarPointerEdits',
  'CalendarNativeDragContext',
  // The week view owns private DOM handles and callbacks, never reflected or persisted.
  'WeekTimeGridView',
  'TagPickerModal',
  'TagGroupAppearanceModal',
  'StatisticsMode',
  'StatisticsControls',
  'StatisticsDetails',
  'StatisticsEvidence',
  'StatisticsSections',
  'StatisticsWorkScheduler',
  'StatisticsCharts',
  'ScopePicker',
  'GroupPicker',
  'StatisticsRowChart',
  // Only CenterPanel owns the capture sessions. It calls methods and never copies their state.
  'CaptureSessions',
  'TaskCaptureController',
  // These note and capture owners expose methods and DOM handles. Their private
  // fields and callbacks are never enumerated, serialized or called by name.
  'Checkbox',
  'NoteViewport',
  'NoteEditors',
  'NoteActions',
  'NoteSection',
  'CaptureMetadataRow',
  'CaptureSurface',
  'CaptureTargetResolver',
  // Only the saved preferences cross the panel boundary. DOM, callbacks and column owners stay local.
  'TaskViewTabBar',
  'TaskViewSession',
  // Navigation and persistence expose methods. Internal state, ports and write queues stay local.
  'PanelNavigator',
  'SettingsPersistenceCoordinator',
  'ListViewControls',
  'TaskKanbanSurface',
  'TaskSearch',
  'TaskSearchService',
  'TaskSearchRuntime',
  // Research exposes search results; its private connections and helpers are never reflected or serialized.
  'ProviderResearch',
  // Settings expose render/dispose; private ports, lifecycle and rendering helpers stay behind methods.
  'ProviderSettingsSection',
  // Tool tables capture the owner through callbacks; only tool definitions/results are spread or serialized.
  'CommandToolOwner',
  // Only query results reach the tools. The turn context and cursor map stay on the private owner.
  'CommandQueries',
  // Retry obligations and normalized lookup keys stay internal; they are never reflected or serialized.
  'CommandPendingOperations',
  // Evidence exposes accepted facts through methods; private query/mutation helpers have no string dispatch.
  'CommandEvidence',
  // Rules views expose methods; DOM references, handlers and local presentation state are private.
  'RulesSurface',
  'RuleInspector',
  'RuleForm',
  // Only rule definitions, facts, preview results and message snapshots cross these owners.
  'RulesStore',
  'RuleFactIndex',
  'RuleSampleBuilder',
  'RuleChatSession',
  'RuleAssistantTurn',
  // The native harness reads RulesRuntime.ports. That property retains its name.
  'RulesRuntime',
]);

function privateOwner(node: ts.Node): string | undefined {
  if (!ts.canHaveModifiers(node)) return undefined;
  if (!(
    ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.PrivateKeyword) ??
    false
  )) {
    return undefined;
  }
  const owner = ts.isParameter(node) ? node.parent.parent : node.parent;
  return ts.isClassDeclaration(owner) ? owner.name?.text : undefined;
}

function suffixSymbol(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (ts.isIdentifier(node)) return checker.getSymbolAtLocation(node);
  if (!ts.isStringLiteralLike(node) || !ts.isLiteralTypeNode(node.parent)) return undefined;
  const access = node.parent.parent;
  return ts.isIndexedAccessTypeNode(access)
    ? checker.getTypeFromTypeNode(access.objectType).getProperty(node.text)
    : undefined;
}

function auditedOwner(declaration: ts.Declaration): boolean {
  const owner = privateOwner(declaration);
  return owner !== undefined && privateOwners.has(owner);
}

function suffixText(node: ts.Node): string | undefined {
  if (
    ts.isIdentifier(node) ||
    ts.isStringLiteralLike(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    return node.text.includes(suffix) ? node.text : undefined;
  }
  return undefined;
}

function reflectedOwners(node: ts.Node, checker: ts.TypeChecker): boolean {
  let expressions: readonly ts.Expression[] = [];
  if (ts.isSpreadAssignment(node) || ts.isSpreadElement(node)) expressions = [node.expression];
  if (
    ts.isCallExpression(node) &&
    /^(?:Object\.(?:assign|keys|values|entries|getOwnPropertyNames|defineProperty)|JSON\.stringify|Reflect\.)/u.test(
      node.expression.getText(),
    )
  ) {
    expressions = node.arguments;
  }
  return expressions.some((expression) =>
    checker
      .getTypeAtLocation(expression)
      .getProperties()
      .some((property) => property.name.endsWith(suffix)),
  );
}

describe('production private member boundary', () => {
  let files: string[];
  let program: ts.Program;
  let checker: ts.TypeChecker;

  beforeAll(() => {
    files = ts.sys.readDirectory(path.join(root, 'src'), ['.ts']);
    const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), (file) =>
      ts.sys.readFile(file),
    ) as {
      config: object;
    };
    const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
    program = ts.createProgram(files, options);
    checker = program.getTypeChecker();
  }, TYPESCRIPT_PROGRAM_TIMEOUT_MS);

  it(
    'reserves the mangling suffix for explicit private declarations in audited owners',
    () => {
      const foundOwners = new Set<string>();
      const violations: string[] = [];
      for (const source of program
        .getSourceFiles()
        .filter((file) => files.includes(file.fileName))) {
        const file = source.fileName;
        function visit(node: ts.Node): void {
          if (reflectedOwners(node, checker)) violations.push(`${file}: reflected private owner`);
          const text = suffixText(node);
          if (text !== undefined) {
            const declarations = suffixSymbol(node, checker)?.getDeclarations() ?? [];
            if (declarations.length === 0 || !declarations.every(auditedOwner)) {
              violations.push(`${file}: unresolved, quoted or public private key ${text}`);
            }
            for (const declaration of declarations) {
              const owner = privateOwner(declaration);
              if (owner !== undefined) foundOwners.add(owner);
            }
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
      expect(violations).toEqual([]);
      expect(foundOwners).toEqual(privateOwners);
      // The audit's type queries also trigger lazy TypeScript initialization on cold CI runners.
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );
});

/** Each lookbehind opener in `code` with the text around it, so a failure names its origin. */
function lookbehindOpeners(code: string): string[] {
  return [...code.matchAll(/\(\?<[=!]/gu)].map((match) =>
    code.slice(Math.max(0, match.index - 40), match.index + 40),
  );
}

function loadArtifact(code: string): typeof TaskCalendarPlugin {
  type LoadedModule = { exports: { default: typeof TaskCalendarPlugin } };
  const module = { exports: {} } as LoadedModule;
  const execute = compileFunction(code, ['module', 'exports', 'require']) as (
    module: LoadedModule,
    exports: LoadedModule['exports'],
    require: (id: string) => unknown,
  ) => void;
  const hostModules = new Map<string, unknown>([
    ['obsidian', obsidian],
    ['@codemirror/autocomplete', autocomplete],
    ['@codemirror/commands', commands],
    ['@codemirror/language', language],
    ['@codemirror/state', state],
    ['@codemirror/view', view],
  ]);
  const used = new Set<string>();
  execute(module, module.exports, (id) => {
    if (!hostModules.has(id)) throw new Error(`Unexpected runtime dependency: ${id}`);
    used.add(id);
    return hostModules.get(id);
  });
  expect(used).toEqual(new Set(hostModules.keys()));
  return module.exports.default;
}

function embeddedPayload(code: string, name: string): string {
  for (const token of tokenizer(code, { ecmaVersion: 2021 })) {
    if (
      token.type === tokTypes.string &&
      'value' in token &&
      typeof token.value === 'string' &&
      token.value.startsWith(`${name}:deflate:`)
    ) {
      return embeddedText(token.value, (source) => source)();
    }
  }
  throw new Error(`Production main.js is missing ${name}`);
}

describe('production JavaScript artifact', () => {
  let directory: string;
  let code: string;
  let workerSource: string;
  let buildStatus: number | null;
  let buildError: string;

  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'abyss-production-artifact-'));
    for (const file of ['src', 'i18n', 'tsconfig.json']) {
      symlinkSync(path.join(root, file), path.join(directory, file));
    }
    writeFileSync(
      path.join(directory, 'package.json'),
      readFileSync(path.join(root, 'package.json')),
    );
    const result = spawnSync(
      process.execPath,
      [path.join(root, 'esbuild.config.mjs'), 'production'],
      {
        cwd: directory,
        encoding: 'utf8',
      },
    );
    buildStatus = result.status;
    buildError = result.stderr;
    expect(buildStatus, buildError).toBe(0);
    code = readFileSync(path.join(directory, 'main.js'), 'utf8');
    workerSource = embeddedPayload(code, 'abyss-task-search-worker');
  }, CHILD_PROCESS_TIMEOUT_MS);

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
    delete (window as unknown as Record<string, unknown>)['renderCalendar'];
  });

  it('builds without a separate notices file within the shared release budget', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      release: { mainJsBudgetBytes: number };
    };
    expect(buildStatus, buildError).toBe(0);
    expect(Buffer.byteLength(code)).toBeLessThanOrEqual(pkg.release.mainJsBudgetBytes);
    expect(Buffer.byteLength(code)).toBeLessThan(5_000_000);
    expect(code).not.toContain(suffix);
  });
  it('packs English without shipping downloaded translations', () => {
    const packed = embeddedPayload(code, 'abyss-english');
    const { ui, command, dates, recurrence } = JSON.parse(
      readFileSync(path.join(root, 'i18n/en.json'), 'utf8'),
    ) as { ui: unknown; command: Record<string, string>; dates: unknown; recurrence: unknown };
    const overrides = Object.fromEntries(
      Object.entries(command).filter(([key, value]) => key !== value),
    );
    expect(JSON.parse(packed)).toEqual({ ui, command: overrides, dates, recurrence });
    expect(code).not.toContain('Сохраните API-ключ выбранного провайдера.');
    expect(code).not.toContain('abyss-command-ru');
    expect(code).not.toContain('任务识别语言');
    expect(code).not.toContain('Языки распознавания задач');
    expect(Buffer.byteLength(code)).toBeLessThan(4_689_920);
  });
  it('documents AI SDK optimizations and excludes the implicit gateway', () => {
    expect(code).not.toContain('lazy UI message schema initializers marked pure.');
    expect(code).toContain('implicit gateway registration removed');
    expect(code).not.toContain('https://ai-gateway.vercel.sh/v1');
  });
  it('omits experimental OpenAI clients while retaining chat, web search and transcription', () => {
    expect(
      code.includes(
        'Package: @ai-sdk/openai@4.0.140\nLicense: Apache-2.0\nModified by Abyss Tasks: the bundle uses direct Zod namespace imports.\nModified by Abyss Tasks: unused experimental batch and realtime clients removed.',
      ),
    ).toBe(true);
    // Anthropic still uses /messages/batches.
    expect(code).not.toContain('"/batches"');
    expect(code).not.toContain('/realtime/client_secrets');
    expect(code).not.toContain('"/audio/speech"');
    expect(code).not.toContain('"/audio/translations"');
    expect(code).toContain('/chat/completions');
    expect(code).toContain('/responses');
    expect(code).toContain('openai.web_search');
    expect(code).toContain('/audio/transcriptions');
  });
  it('ships one legacy schema converter for the AI SDK and OpenRouter', () => {
    expect(code.split('Let zodToJsonSchema decide on which parser to use')).toHaveLength(2);
    expect(code).toContain('Zod 3 conversion uses the AI SDK peer.');
  });
  it('ships the exact installed license texts for the approved runtime inventory', () => {
    for (const file of [
      'node_modules/@modelcontextprotocol/server/LICENSE',
      'node_modules/.pnpm/@modelcontextprotocol+core@2.6.0/node_modules/@modelcontextprotocol/core/LICENSE',
      'node_modules/.pnpm/@opentelemetry+api@1.9.1/node_modules/@opentelemetry/api/LICENSE',
      'node_modules/@tanstack/charts/LICENSE',
      'node_modules/.pnpm/d3-array@3.2.4/node_modules/d3-array/LICENSE',
      'node_modules/.pnpm/d3-scale@4.0.2/node_modules/d3-scale/LICENSE',
      'node_modules/.pnpm/d3-shape@3.2.0/node_modules/d3-shape/LICENSE',
      'node_modules/.pnpm/tslib@2.9.1/node_modules/tslib/LICENSE.txt',
      'node_modules/.pnpm/internmap@2.0.3/node_modules/internmap/LICENSE',
      'node_modules/minisearch/LICENSE.txt',
      'node_modules/fflate/LICENSE',
      'node_modules/chrono-node/LICENSE.txt',
      'node_modules/jose/LICENSE.md',
      'node_modules/rrule/LICENCE',
      'node_modules/@ai-sdk/openai/LICENSE',
      'node_modules/@ai-sdk/anthropic/LICENSE',
      'node_modules/@ai-sdk/groq/LICENSE',
      'node_modules/@ai-sdk/cerebras/LICENSE',
      'node_modules/.pnpm/@ai-sdk+openai-compatible@3.0.109_zod@4.6.7/node_modules/@ai-sdk/openai-compatible/LICENSE',
      'node_modules/@openrouter/ai-sdk-provider/LICENSE',
      'node_modules/zod/LICENSE',
      'node_modules/ai/LICENSE',
      'node_modules/.pnpm/@ai-sdk+gateway@4.0.175_zod@4.6.7/node_modules/@ai-sdk/gateway/LICENSE',
      'node_modules/.pnpm/@vercel+oidc@6.0.3/node_modules/@vercel/oidc/LICENSE',
      'node_modules/.pnpm/@ai-sdk+provider@4.0.43/node_modules/@ai-sdk/provider/LICENSE',
      'node_modules/.pnpm/@ai-sdk+openai@4.0.140_zod@4.6.7/node_modules/@ai-sdk/provider-utils/src/to-json-schema/zod3-to-json-schema/LICENSE',
      'node_modules/.pnpm/eventsource-parser@3.1.1/node_modules/eventsource-parser/LICENSE',
      'node_modules/.pnpm/@workflow+serde@4.1.0/node_modules/@workflow/serde/LICENSE.md',
    ])
      expect(code.includes(readFileSync(path.join(root, file), 'utf8').trim()), file).toBe(true);
    expect(code).toContain(
      'Component: zod-to-json-schema (vendored by @ai-sdk/provider-utils and @openrouter/ai-sdk-provider)\nLicense: ISC',
    );
    expect([...code.matchAll(/^Package: (.+)$/gm)].map((match) => match[1])).toEqual([
      '@tanstack/charts@1.5.1',
      'd3-array@3.2.4',
      'd3-scale@4.0.2',
      'd3-shape@3.2.0',
      'tslib@2.9.1',
      'internmap@2.0.3',
      'minisearch@7.2.0',
      'fflate@0.8.4',
      'chrono-node@2.10.3',
      'jose@6.3.1',
      'rrule@2.8.1',
      'ai@7.1.14',
      '@ai-sdk/gateway@4.0.175',
      '@ai-sdk/openai@4.0.140',
      '@ai-sdk/anthropic@4.0.125',
      '@ai-sdk/groq@4.0.99',
      '@ai-sdk/cerebras@3.0.110',
      '@ai-sdk/openai-compatible@3.0.109',
      '@ai-sdk/provider@4.0.43',
      '@ai-sdk/provider-utils@5.0.96',
      '@vercel/oidc@6.0.3',
      '@openrouter/ai-sdk-provider@3.1.0',
      'zod@4.6.7',
      'eventsource-parser@3.1.1',
      '@workflow/serde@4.1.0',
      '@modelcontextprotocol/server@2.6.0',
      '@modelcontextprotocol/core@2.6.0',
      '@opentelemetry/api@1.9.1',
    ]);
    const rewrittenProviders = [
      ...code.matchAll(
        /^Package: (.+)@[^@\n]+\nLicense: Apache-2.0\nModified by Abyss Tasks: the bundle uses direct Zod namespace imports\./gm,
      ),
    ].map((entry) => entry[1]);
    expect(rewrittenProviders).toEqual([
      '@ai-sdk/openai',
      '@ai-sdk/anthropic',
      '@ai-sdk/groq',
      '@ai-sdk/cerebras',
      '@ai-sdk/openai-compatible',
      '@openrouter/ai-sdk-provider',
    ]);
    const policy = obsidian.parseYaml(
      readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8'),
    ) as { minimumReleaseAge: number; minimumReleaseAgeExclude: readonly string[] };
    expect(policy.minimumReleaseAge).toBe(1440);
    expect(policy.minimumReleaseAgeExclude).toEqual([]);
  });

  function loadRulesWorker(scope: object): void {
    const execute = compileFunction(embeddedPayload(code, 'abyss-rules-worker'), ['self']) as (
      scope: object,
    ) => void;
    execute(scope);
  }

  it('leaves window message handlers untouched when the rules bundle runs outside a worker', () => {
    const scope = { document, onmessage: null };
    loadRulesWorker(scope);
    expect(scope.onmessage).toBeNull();
  });

  it('rejects foreign messages before they can replace an in-progress rule evaluation', () => {
    const replies: unknown[] = [];
    const scope = {
      onmessage: undefined as ((event: MessageEvent) => void) | undefined,
      postMessage: (reply: unknown) => replies.push(reply),
    };
    loadRulesWorker(scope);
    const receive = expectDefined(scope.onmessage);
    const header = { type: 'begin', mode: 'plan', rules: [], today: '2026-12-10', statuses: [] };
    receive(new MessageEvent('message', { data: header }));
    const data = { ...header, mode: 'preview' };
    receive(new MessageEvent('message', { origin: 'https://example.org', data }));
    receive(new MessageEvent('message', { source: window, data }));
    receive(new MessageEvent('message', { data: { type: 'finish' } }));
    expect(replies).toEqual([{ mode: 'plan', plan: { intents: [], issues: [] } }]);
  });

  it('embeds a self-contained browser worker and executes its minified ready/add/query protocol', async () => {
    expect(lookbehindOpeners(workerSource)).toEqual([]);
    expect(workerSource).not.toMatch(/\brequire\s*\(|\bimport\s*\(/u);
    const replies: Array<{ type: string; value?: { total: number } }> = [];
    const scope = {
      onmessage: undefined as ((event: { data: unknown }) => void) | undefined,
      postMessage: (reply: { type: string }) => replies.push(reply),
    };
    const executeWorker = compileFunction(workerSource, ['self']) as (scope: unknown) => void;
    executeWorker(scope);
    const send = async (data: unknown) => {
      scope.onmessage?.({ data: structuredClone(data) });
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    await send({ type: 'init', epoch: 1, id: 0 });
    expect(replies[0]?.type).toBe('ready');
    await send({ type: 'mutate', epoch: 1, id: 1, operation: { type: 'begin', path: 'a.md' } });
    await send({
      type: 'mutate',
      epoch: 1,
      id: 2,
      operation: {
        type: 'add',
        documents: [
          {
            id: 1,
            rootId: 1,
            order: { filePath: 'a.md', line: 0, childLines: [] },
            title: 'needle',
            description: '',
            comments: '',
            tags: '',
            metadata: '',
            links: '',
            sourcePath: '',
          },
        ],
      },
    });
    await send({ type: 'mutate', epoch: 1, id: 3, operation: { type: 'commit', path: 'a.md' } });
    await send({ type: 'mutate', epoch: 1, id: 4, operation: { type: 'publish', generation: 1 } });
    await send({
      type: 'open',
      epoch: 1,
      id: 5,
      allocationId: 'reserved-artifact',
      generation: 1,
      request: {
        kind: 'roots',
        includeSourcePath: false,
        query: {
          original: 'needle',
          tokens: [{ term: 'needle', edits: 2, prefix: true, swaps: [] }],
        },
      },
    });
    expect(replies[replies.length - 1]?.value?.total).toBe(1);
    expect(replies[replies.length - 1]?.value).toMatchObject({ id: 'reserved-artifact' });
    const reserved = {
      id: 'reserved-artifact',
      generation: 1,
      total: 0,
      kind: 'roots',
      access: 'forward',
    };
    await send({ type: 'release', epoch: 1, id: 6, cursor: reserved });
    await send({
      type: 'read',
      epoch: 1,
      id: 7,
      cursor: { ...reserved, total: 1 },
      offset: 0,
      limit: 1,
    });
    expect(replies[replies.length - 1]).toMatchObject({ type: 'failure', code: 'cursor-expired' });
  });

  it.each(['init', 'operation', 'maintenance'] as const)(
    'reports a sanitized terminal Worker error when %s reply transport fails',
    (phase) => {
      // Isolate rejection reporting from Vitest and execute the unchanged minified Worker.
      const script = `
        const source = ${JSON.stringify(workerSource)};
        const phase = ${JSON.stringify(phase)};
        const reported = [], unhandled = [], synchronous = [], failedReplies = [];
        let timerCalls = 0;
        process.on('unhandledRejection', (error) => unhandled.push(String(error)));
        const scope = {
          onmessage: undefined,
          postMessage(reply) {
            if ((phase === 'init' && reply.type === 'ready') ||
                (phase === 'operation' && reply.type !== 'ready') ||
                (phase === 'maintenance' && reply.type === 'failure' && reply.id === 0)) {
              failedReplies.push(reply);
              throw new Error('private transport contents');
            }
          },
        };
        const reportMicrotask = (callback) => queueMicrotask(() => {
          try { callback(); } catch (error) {
            reported.push({ name: error.name, message: error.message });
          }
        });
        const failMaintenanceTimer = () => {
          timerCalls++;
          throw new Error('private maintenance contents');
        };
        new Function('self', 'queueMicrotask', 'setTimeout', source)(scope, reportMicrotask, failMaintenanceTimer);
        const send = async (message) => {
          try { scope.onmessage({ data: message }); } catch (error) { synchronous.push(String(error)); }
          for (let turn = 0; turn < 30; turn++) await Promise.resolve();
        };
        await send({ type: 'init', epoch: 4, id: 0 });
        if (phase === 'operation')
          await send({ type: 'mutate', epoch: 4, id: 1, operation: { type: 'publish', generation: 1 } });
        if (phase === 'maintenance') {
          const mutate = (id, operation) => send({ type: 'mutate', epoch: 4, id, operation });
          await mutate(1, { type: 'begin', path: 'a.md' });
          await mutate(2, { type: 'add', documents: [{
            id: 1, rootId: 1, order: { filePath: 'a.md', line: 0, childLines: [] },
            title: Array.from({ length: 1100 }, (_, i) => 'term' + i).join(' '),
            description: '', comments: '', tags: '', metadata: '', links: '', sourcePath: '',
          }] });
          await mutate(3, { type: 'commit', path: 'a.md' });
          await mutate(4, { type: 'publish', generation: 1 });
          await mutate(5, { type: 'remove', path: 'a.md' });
          await mutate(6, { type: 'publish', generation: 2 });
        }
        await new Promise((resolve) => setImmediate(resolve));
        process.stdout.write(JSON.stringify({ reported, unhandled, synchronous, failedReplies, timerCalls }));
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        encoding: 'utf8',
        timeout: CHILD_PROCESS_TIMEOUT_MS,
      });
      expect(result.status, result.stderr).toBe(0);
      const observed = JSON.parse(result.stdout) as {
        reported: Array<{ name: string; message: string }>;
        unhandled: string[];
        synchronous: string[];
        failedReplies: unknown[];
        timerCalls: number;
      };
      expect(observed.reported).toEqual([{ name: 'Error', message: 'Search worker failed' }]);
      expect(observed.unhandled).toEqual([]);
      expect(observed.synchronous).toEqual([]);
      const failedReply = {
        init: { epoch: 4, type: 'ready' },
        operation: { epoch: 4, id: 1, type: 'success' },
        maintenance: {
          epoch: 4,
          id: 0,
          type: 'failure',
          code: 'unavailable',
          message: 'Search maintenance failed',
        },
      }[phase];
      expect(observed.failedReplies).toEqual([failedReply]);
      expect(observed.timerCalls).toBe(phase === 'maintenance' ? 1 : 0);
      expect(result.stdout).not.toContain('private');
      expect(result.stderr).toBe('');
    },
    CHILD_PROCESS_TIMEOUT_MS,
  );

  it('ships no lookbehind, which iOS before 16.4 cannot compile', () => {
    expect(lookbehindOpeners(code)).toEqual([]);
  });

  it('finds each lookbehind opener and no other group', () => {
    const negative = ['(?', '<!a)'].join('');
    const positive = ['(?', '<=b)'].join('');

    expect(
      lookbehindOpeners(`x=/${negative}c/u;y=/(?<name>d)(?=e)(?!f)(?:g)/u;z=/${positive}h/u`),
    ).toHaveLength(2);
  });

  it('keeps lifecycle, task API, and persisted property names in the bundle', () => {
    for (const key of [
      'onload',
      'onunload',
      'onOpen',
      'onClose',
      'getViewType',
      'getDisplayText',
      'display',
      'execute',
      'editBatch',
      'listNodes',
      'dependencies',
      'dependsOn',
      'dependencyId',
      'revision',
      'outcomeTarget',
      'taskStatuses',
      'taskLifecycle',
      'recurrence',
    ]) {
      expect(new RegExp(`\\b${key}\\b`, 'u').test(code), key).toBe(true);
    }
  });

  it('loads the actual CommonJS artifact through the Obsidian entry point', async () => {
    const Plugin = loadArtifact(code);
    const app = appWithFiles({});
    // Obsidian installs the plugin directory before loading its entry point.
    await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/abyss-tasks`);
    (app.workspace as unknown as { layoutReady: boolean }).layoutReady = false;
    const notices = vi.spyOn(
      obsidian.Notice.prototype as unknown as {
        constructor__(message: unknown, duration?: number): void;
      },
      'constructor__',
    );
    const plugin = new Plugin(app, {
      id: 'abyss-tasks',
      name: 'Abyss Tasks',
      author: 'Fixture',
      version: '1.0.0',
      minAppVersion: '1.0.0',
      description: 'Production artifact test',
    });
    try {
      await plugin.onload();
      expect(notices).not.toHaveBeenCalled();
      expect(plugin.queries.list()).toEqual([]);
      expect(plugin.queries.listNodes()).toEqual([]);
      expect(plugin.settings.taskStatuses.length).toBeGreaterThan(0);
      expect(typeof plugin.tasks.execute).toBe('function');
      expect((window as unknown as Record<string, unknown>)['renderCalendar']).toBeUndefined();
    } finally {
      plugin.onunload();
    }
  });

  it('searches and hydrates real tasks and explicitly retires a minified plugin cursor', async () => {
    const urls = new Map<string, Blob>();
    const workerErrors: unknown[] = [];
    const executeBlob = async (blob: Blob, scope: unknown): Promise<void> => {
      const source = await blob.text();
      const executeWorker = compileFunction(source, ['self']) as (scope: unknown) => void;
      executeWorker(scope);
    };
    // Supply browser transport APIs; execute the actual Blob/embedded worker, including replies.
    vi.stubGlobal('Blob', RuntimeBlob);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL(blob: Blob): string {
          const url = `blob:artifact-${urls.size}`;
          urls.set(url, blob);
          return url;
        }
        static override revokeObjectURL(url: string): void {
          urls.delete(url);
        }
      },
    );
    vi.stubGlobal(
      'Worker',
      class {
        onmessage: ((event: { data: unknown }) => void) | undefined;
        private terminated = false;
        private readonly scope = {
          onmessage: undefined as ((event: { data: unknown }) => void) | undefined,
          postMessage: (data: unknown): void => {
            if (!this.terminated) this.onmessage?.({ data: structuredClone(data) });
          },
        };
        private ready: Promise<void> | undefined;
        constructor(private readonly url: string) {}
        postMessage(data: unknown): void {
          this.ready ??= executeBlob(expectDefined(urls.get(this.url)), this.scope);
          const message = structuredClone(data);
          void this.ready
            .then(() => {
              if (!this.terminated) this.scope.onmessage?.({ data: message });
            })
            .catch((error: unknown) => {
              workerErrors.push(error);
            });
        }
        terminate(): void {
          this.terminated = true;
          this.scope.onmessage = undefined;
        }
      },
    );
    const Plugin = loadArtifact(code);
    const app = appWithFiles({
      'artifact.md': '- [ ] needle artifact\n- [ ] unrelated\n',
    });
    await app.vault.adapter.mkdir(`${app.vault.configDir}/plugins/abyss-tasks`);
    const workspace = app.workspace as unknown as {
      layoutReady: boolean;
      setLayoutReady__(): void;
    };
    workspace.layoutReady = false;
    const plugin = new Plugin(app, {
      id: 'abyss-tasks',
      name: 'Abyss Tasks',
      author: 'Fixture',
      version: '1.0.0',
      minAppVersion: '1.0.0',
      description: 'Nonempty production search artifact test',
    });
    const controller = new AbortController();
    let cursor: Awaited<ReturnType<TaskCalendarPlugin['search']['open']>> | undefined;
    const states: string[] = [];
    let unsubscribe: (() => void) | undefined;
    try {
      await plugin.onload();
      workspace.setLayoutReady__();
      unsubscribe = plugin.search.subscribe((state) => states.push(state.phase));
      await plugin.search.prepare(controller.signal);
      cursor = await plugin.search.open({ kind: 'nodes', query: 'needle' }, controller.signal);
      expect(cursor).toMatchObject({ kind: 'nodes', access: 'random', total: 1 });
      const batch = await plugin.search.read(cursor, 0, 1, controller.signal);
      expect(batch.hits).toHaveLength(1);
      expect(batch.hits[0]?.address).toMatchObject({ childLines: [] });
      const hydrated = await plugin.search.resolveHits(batch.hits, controller.signal);
      expect(hydrated).toHaveLength(1);
      expect(hydrated[0]?.task.node.title).toBe('needle artifact');
      expect(hydrated[0]?.task.root.ref.filePath).toBe('artifact.md');
      // Random-access cursors stay alive after exhaustion, so release is observable here.
      expect((await plugin.search.read(cursor, 0, 1, controller.signal)).hits).toEqual(batch.hits);
      plugin.search.release(cursor);
      await expect(plugin.search.read(cursor, 0, 1, controller.signal)).rejects.toMatchObject({
        code: 'cursor-expired',
      });
      expect(states).toContain('ready');
    } finally {
      if (cursor !== undefined) plugin.search.release(cursor);
      controller.abort();
      unsubscribe?.();
      plugin.onunload();
      vi.unstubAllGlobals();
    }
    expect(workerErrors).toEqual([]);
    expect(urls.size).toBe(0);
  });
});
