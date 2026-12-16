import { Platform } from 'obsidian';
import ts from 'typescript';
import { expect, it } from 'vitest';
import en from '../i18n/en.json';
import { LocaleService, type LocaleId } from '../src/languages/LocaleService';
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
    dates: { ...en.dates, tomorrow: [] },
  };
  expect(checkCatalog('fixture', bad)).toEqual(
    expect.arrayContaining([
      'fixture > ui.today > missing or empty translation',
      'fixture > ui.removeLanguage > expected placeholders {language}',
      'fixture > unexpected ui.obsolete',
      'fixture > dates.tomorrow > expected a nonempty vocabulary',
    ]),
  );
});

it('keeps every translation complete, parameter-compatible and loadable by the plugin', async () => {
  const errors: string[] = [];
  const files = readdirSync(`${root}i18n`)
    .filter((name) => name.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b));
  expect(files).toEqual(['en.json', 'ru.json', 'zh.json']);
  for (const id of ['en', 'ru', 'zh'] as const) {
    const file = `i18n/${id}.json`;
    const text = readFileSync(root + file, 'utf8');
    const data = record(JSON.parse(text));
    errors.push(...checkCatalog(file, data));
    expect(String(data['locale']).toLowerCase(), file).toBe(id);
    expect(data['schemaVersion'], file).toBe(1);
    if (id !== 'en') await verifyDownload(id, text);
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
function displayValue(node: ts.Node): ts.Expression | undefined {
  if (ts.isCallExpression(node)) return firstValue(node);
  if (ts.isNewExpression(node) && node.expression.getText() === 'Notice')
    return node.arguments?.[0];
  if (ts.isPropertyAssignment(node) && textProps.has(node.name.getText().replaceAll(/['"]/gu, '')))
    return node.initializer;
  return ts.isBinaryExpression(node) ? assignedValue(node) : undefined;
}
function assignedValue(node: ts.BinaryExpression): ts.Expression | undefined {
  if (
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    ['title', 'textContent', 'placeholder', 'ariaLabel'].includes(node.left.name.text)
  )
    return node.right;
  return undefined;
}
function literals(node: ts.Expression): string[] {
  if (ts.isConditionalExpression(node))
    return [...literals(node.whenTrue), ...literals(node.whenFalse)];
  if (ts.isTemplateExpression(node))
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
  return ts.isStringLiteralLike(node) ? [node.text] : [];
}
function untranslated(file: string, source: string): string[] {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  function walk(node: ts.Node): void {
    const value = displayValue(node);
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
        const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
        errors.push(`${file}:${String(line)} > ${literal}`);
      }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return errors;
}

it(
  'flags new hardcoded UI strings with file and line numbers',
  () => {
    expect(
      untranslated('example.ts', "s.setName('New feature'); new Notice('Updated');"),
    ).toHaveLength(2);
    const errors: string[] = [];
    for (const file of readdirSync(`${root}src`, { recursive: true, encoding: 'utf8' })) {
      if (
        !/^(?:(?:panels|ui|views|settings)\/.*|mcp\/settings|main|tags\/RenameTagModal)\.ts$/u.test(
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
