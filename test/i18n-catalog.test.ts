import { Platform } from 'obsidian';
import ts from 'typescript';
import { expect, it } from 'vitest';
import en from '../i18n/en.json';
import {
  LocaleService,
  isLocaleId,
  languageRegistry,
  localeIds,
  parseDownload,
  resolveLocale,
  type LocaleId,
} from '../src/languages/LocaleService';
import { SOURCE_WALK_TIMEOUT_MS } from './support/timeouts';

async function nodeFiles() {
  if (!Platform.isDesktop) throw new Error('Catalog verification needs the source tree');
  return import('node:fs');
}

const { readFileSync, readdirSync } = await nodeFiles();
const root = `${import.meta.dirname}/../`;
function parameters(text: string): string {
  return (text.match(/\{[a-z]\w*\}/giu) ?? []).sort().join(' ');
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function checkEntry(expected: unknown, actual: unknown): string | undefined {
  if (Array.isArray(expected)) {
    if (
      !Array.isArray(actual) ||
      actual.length === 0 ||
      actual.some((term) => typeof term !== 'string' || term.trim() === '')
    )
      return 'expected a nonempty vocabulary';
  } else if (typeof actual !== 'string' || actual.trim() === '')
    return 'missing or empty translation';
  else if (typeof expected === 'string' && parameters(expected) !== parameters(actual))
    return `expected placeholders ${parameters(expected)}`;
  return undefined;
}

function checkCatalog(file: string, pack: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const section of ['ui', 'command', 'dates', 'recurrence'] as const) {
    const values = record(pack[section]);
    for (const [key, expected] of Object.entries(en[section])) {
      const error = checkEntry(expected, values[key]);
      if (error !== undefined) errors.push(`${file} > ${section}.${key} > ${error}`);
    }
    for (const key of Object.keys(values)) {
      if (section === 'command' && !/^[a-z][a-zA-Z0-9]*$/u.test(key))
        errors.push(`${file} > command.${key} > expected a lower camel case ID`);
      if (!Object.prototype.hasOwnProperty.call(en[section], key))
        errors.push(`${file} > unexpected ${section}.${key}`);
    }
  }
  return errors;
}

it('identifies stale translations and missing keys, vocabulary and parameters', () => {
  const bad = {
    ...en,
    ui: { ...en.ui, today: ' ', removeLanguage: 'Remove', obsolete: 'x' },
    command: { ...en.command, 'Ready.': 'Ready.', save_failed: 'Save failed.' },
    dates: { ...en.dates, tomorrow: [] },
  };
  expect(checkCatalog('fixture', bad)).toEqual(
    expect.arrayContaining([
      'fixture > ui.today > missing or empty translation',
      'fixture > ui.removeLanguage > expected placeholders {language}',
      'fixture > unexpected ui.obsolete',
      'fixture > command.Ready. > expected a lower camel case ID',
      'fixture > command.save_failed > expected a lower camel case ID',
      'fixture > dates.tomorrow > expected a nonempty vocabulary',
    ]),
  );
});

it('keeps every translation complete, parameter-compatible and loadable by the plugin', async () => {
  const errors: string[] = [];
  const files = readdirSync(`${root}i18n`)
    .filter((name) => name.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b));
  for (const id of localeIds) {
    expect(files, `Missing i18n/${id}.json`).toContain(`${id}.json`);
    expect(resolveLocale(id)).toBe(id);
    expect(languageRegistry[id].recurrence.id).toBe(id);
  }
  for (const name of files) {
    const file = `i18n/${name}`;
    const id = name.slice(0, -5);
    expect(id, file).toMatch(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/u);
    const text = readFileSync(root + file, 'utf8');
    const data = record(JSON.parse(text));
    const issues = checkCatalog(file, data);
    errors.push(...issues);
    expect(String(data['locale']).toLowerCase(), file).toBe(id);
    expect(data['schemaVersion'], file).toBe(1);
    if (id === 'en' || issues.length > 0) continue;
    // A proposed pack must be safe to load even before its parser ships.
    if (isLocaleId(id)) await verifyDownload(id, text);
    else expect(parseDownload(text, id), file).not.toBe('invalid');
  }
  expect(errors.join('\n')).toBe('');
});

async function verifyDownload(id: LocaleId, text: string): Promise<void> {
  const service = new LocaleService({
    version: '1.0.0',
    storage: {
      read: async () => null,
      remove: async () => {},
      replace: async () => {},
      download: async () => ({ status: 200, text }),
    },
  });
  await service.change(id);
  expect(service.current?.locale, `Rejected i18n/${id}.json`).toBe(id);
  service.dispose();
}

const textCalls = new Set([
  'setName',
  'setTitle',
  'setText',
  'setTooltip',
  'setButtonText',
  'setDesc',
  'setPlaceholder',
  'setAriaLabel',
  'createTextNode',
]);
const textProps = new Set([
  'text',
  'aria-label',
  'aria-description',
  'title',
  'placeholder',
  'label',
]);

function firstValue(call: ts.CallExpression): ts.Expression | undefined {
  if (ts.isIdentifier(call.expression) && call.expression.text === 'setTooltip')
    return call.arguments[1];
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  const method = call.expression.name.text;
  if (textCalls.has(method)) return call.arguments[0];
  const key = call.arguments[0];
  if (
    method === 'setAttribute' &&
    key !== undefined &&
    ts.isStringLiteral(key) &&
    textProps.has(key.text)
  )
    return call.arguments[1];
  return undefined;
}
// A CommandFailure in model tools can be a protocol instruction. At these boundaries
// the same error reaches the user directly.
const commandErrorSources = new Set([
  'main.ts',
  'ai/CommandAgent.ts',
  'ai/CommandSession.ts',
  'ai/CommandSessionOwner.ts',
  'ai/commandWrites.ts',
  'ai/commandProposal.ts',
  'ai/commandSelection.ts',
  'ai/providers/ProviderResearch.ts',
]);
function commandError(node: ts.Node, file: string): ts.Expression | undefined {
  if (ts.isNewExpression(node))
    return commandErrorSources.has(file) || file.startsWith('ai/voice/') || file.startsWith('ui/')
      ? commandFailureMessage(node)
      : undefined;
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const method = node.expression.name.text;
  if (method === 'failure' || (method === 'fail' && file.startsWith('ai/voice/')))
    return node.arguments[0];
  return undefined;
}
function commandFailureMessage(node: ts.NewExpression): ts.Expression | undefined {
  return node.expression.getText() === 'CommandFailure' ? node.arguments?.[1] : undefined;
}
function sessionValue(node: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(node)) return;
  if (ts.isIdentifier(node.expression))
    return node.expression.text === 'commandStatus' ? node.arguments[1] : undefined;
  if (!ts.isPropertyAccessExpression(node.expression)) return;
  const method = node.expression.name.text;
  if (method === 'status' || method === 'exchange') return node.arguments[1];
  if (method === 'question' && node.arguments.length === 1) return node.arguments[0];
  return undefined;
}
function commandProperty(node: ts.PropertyAssignment): boolean {
  const key = node.name.getText();
  if (['activeQuestion', 'previousQuestion', 'errorMessage'].includes(key)) return true;
  return (
    key === 'message' && node.parent.properties.some((entry) => entry.name?.getText() === 'kind')
  );
}
function displayValue(node: ts.Node, file: string): ts.Expression | undefined {
  if (ts.isCallExpression(node)) return firstValue(node);
  if (ts.isNewExpression(node) && node.expression.getText() === 'Notice')
    return node.arguments?.[0];
  if (ts.isPropertyAssignment(node)) {
    if (file.startsWith('ai/')) return commandProperty(node) ? node.initializer : undefined;
    if (textProps.has(node.name.getText().replaceAll(/['"]/gu, ''))) return node.initializer;
  }
  return ts.isBinaryExpression(node) ? assignedValue(node, file) : undefined;
}
function assignedValue(node: ts.BinaryExpression, file: string): ts.Expression | undefined {
  if (
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    (['title', 'textContent', 'placeholder', 'ariaLabel'].includes(node.left.name.text) ||
      (file.startsWith('ai/voice/') && node.left.name.text === 'message'))
  )
    return node.right;
  return undefined;
}
function literals(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node)) return literals(node.expression);
  if (
    ts.isBinaryExpression(node) &&
    [
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.PlusToken,
    ].includes(node.operatorToken.kind)
  )
    return [...literals(node.left), ...literals(node.right)];
  if (ts.isConditionalExpression(node))
    return [...literals(node.whenTrue), ...literals(node.whenFalse)];
  if (ts.isTemplateExpression(node))
    return [
      node.head.text,
      ...node.templateSpans.flatMap((span) => [...literals(span.expression), span.literal.text]),
    ];
  return ts.isStringLiteralLike(node) ? [node.text] : [];
}
function untranslated(file: string, source: string): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  const ai = file.startsWith('ai/');
  const command = ai || file === 'main.ts' || file.startsWith('ui/commandMode/');
  function report(node: ts.Node, reason: string): void {
    const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
    errors.push(`${file}:${String(line)} > ${reason}`);
  }
  function checkedValue(node: ts.Node): ts.Expression | undefined {
    const stored = command ? sessionValue(node) : undefined;
    if (
      ai &&
      stored !== undefined &&
      ts.isCallExpression(stored) &&
      stored.expression.getText() === 't'
    )
      report(node, 'use commandRef for stored messages');
    return stored ?? (command ? commandError(node, file) : undefined) ?? displayValue(node, file);
  }
  function walk(node: ts.Node): void {
    const value = checkedValue(node);
    if (value !== undefined)
      for (const literal of literals(value)) {
        if (!/\p{L}{2}/u.test(literal)) continue;
        // Protocol names, data keys and literal Markdown examples must survive locale changes.
        if (
          [
            'MCP',
            'URL',
            'text',
            'label',
            'title',
            '#Task/one-off',
            'tasks/active.md',
            'templates/task.md',
            'tasks/archive.md',
            '## Tasks',
            '#Task/inbox',
            '#Work, #side-project',
            '#Tag',
          ].includes(literal)
        )
          continue;
        report(node, literal);
      }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return errors;
}

it('flags untranslated command statuses, prompts, failures and tooltip text', () => {
  const file = 'ai/CommandSession.ts';
  const source = [
    "this.status('error', detail ?? 'Retry later.');",
    "this.question(ready ? 'Сохранить?' : commandRef('wait'));",
    "const status = {kind: 'ready', message: '已保存'};",
    "throw new CommandFailure('STALE', 'Please reload.');",
    "commandStatus('saved', 'Saved.');",
    "session.exchange('agent', 'Ready.');",
  ].join('\n');
  expect(untranslated(file, source)).toEqual([
    'ai/CommandSession.ts:1 > Retry later.',
    'ai/CommandSession.ts:2 > Сохранить?',
    'ai/CommandSession.ts:3 > 已保存',
    'ai/CommandSession.ts:4 > Please reload.',
    'ai/CommandSession.ts:5 > Saved.',
    'ai/CommandSession.ts:6 > Ready.',
  ]);
  expect(
    untranslated(
      'ui/commandMode/CommandTree.ts',
      [
        "this.options.failure('Try again.'); setTooltip(button, 'Save');",
        "session.status('ready', `${done ? 'Ready.' : detail}`);",
      ].join('\n'),
    ),
  ).toEqual([
    'ui/commandMode/CommandTree.ts:1 > Try again.',
    'ui/commandMode/CommandTree.ts:1 > Save',
    'ui/commandMode/CommandTree.ts:2 > Ready.',
  ]);
  expect(
    untranslated(
      'ai/voice/CommandVoiceController.ts',
      "this.message = 'Recording'; this.fail('No microphone');",
    ),
  ).toEqual([
    'ai/voice/CommandVoiceController.ts:1 > Recording',
    'ai/voice/CommandVoiceController.ts:1 > No microphone',
  ]);
});

it('allows model instructions, protocol fields, verbatim input and translated labels', () => {
  const source = [
    "const prompt = {instructions: 'Use only these fields.', label: 'task handle'};",
    "throw new CommandFailure('INVALID', 'Use the current reference.');",
    "session.status('ready', commandRef('draftDiscarded'));",
    'session.question(user.text);',
    "evidence.question('search', result);",
    "const status = commandStatus('saved', commandRef('saved'));",
    "ctx.addIssue({code: 'custom', message: 'Invalid input.'});",
  ].join('\n');
  expect(untranslated('ai/commandTools.ts', source)).toEqual([]);
});

it('keeps command status and question translations deferred until display', () => {
  const source = [
    "commandStatus('saved', t('command.saved'));",
    "session.status('ready', t('command.ready'));",
    "session.question(t('command.prompt'));",
    "session.exchange('agent', t('command.ready'));",
    "session.status('saved', commandRef('saved'));",
    "throw new CommandFailure('VOICE', t('command.voiceFailed'));",
  ].join('\n');
  expect(untranslated('ai/voice/CommandVoiceController.ts', source)).toEqual([
    'ai/voice/CommandVoiceController.ts:1 > use commandRef for stored messages',
    'ai/voice/CommandVoiceController.ts:2 > use commandRef for stored messages',
    'ai/voice/CommandVoiceController.ts:3 > use commandRef for stored messages',
    'ai/voice/CommandVoiceController.ts:4 > use commandRef for stored messages',
  ]);
});

it(
  'flags new hardcoded UI strings with file and line numbers',
  () => {
    expect(
      untranslated('example.ts', "s.setName('New feature'); new Notice('Updated');"),
    ).toHaveLength(2);
    const errors: string[] = [];
    for (const file of readdirSync(`${root}src`, { recursive: true, encoding: 'utf8' })) {
      if (
        !/^(?:(?:ai|panels|ui|views|settings)\/.*|mcp\/settings|main|tags\/RenameTagModal)\.ts$/u.test(
          file,
        )
      )
        continue;
      errors.push(...untranslated(file, readFileSync(`${root}src/${file}`, 'utf8')));
    }
    expect(errors.join('\n')).toBe('');
  },
  SOURCE_WALK_TIMEOUT_MS,
);
