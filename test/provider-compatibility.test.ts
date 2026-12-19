// @vitest-environment node
import { zodSchema } from 'ai';
import { transformSync } from 'esbuild';
import { Platform } from 'obsidian';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import * as legacy from 'zod/v3';
import * as current from 'zod/v4';
import { CHILD_PROCESS_TIMEOUT_MS } from './support/timeouts';

const nodeTools = async () => {
  if (!Platform.isDesktop) throw new Error('Installed compatibility fixtures require desktop');
  return Promise.all([import('node:fs'), import('node:module'), import('node:vm')]);
};
const [{ readFileSync }, { createRequire }, { compileFunction }] = await nodeTools();
const require = createRequire(import.meta.url);
const sdkRequire = createRequire(require.resolve('@ai-sdk/openai'));

// The legacy converter is bundled privately. Exercise its actual installed function,
// rather than inventing a public provider option or duplicating its implementation.
function converter(entry: string): (regex: RegExp, refs: object) => string {
  const sdk = entry === '@ai-sdk/provider-utils';
  const file = (sdk ? sdkRequire : require).resolve(entry);
  let text = readFileSync(file, 'utf8');
  if (sdk) {
    // The SDK re-exports its one converter from a content-hashed schema module.
    const schema = ts
      .preProcessFile(text)
      .importedFiles.find(({ fileName }) => fileName.startsWith('./schema-'));
    if (schema === undefined) throw new Error('Cannot locate the installed provider schema module');
    text = readFileSync(createRequire(file).resolve(schema.fileName), 'utf8');
  }
  const source = ts.createSourceFile(
    'provider.js',
    text,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.JS,
  );
  const declaration = source.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'stringifyRegExpWithFlags',
  );
  if (declaration === undefined) throw new Error('Recheck the pinned provider compatibility patch');
  return compileFunction(
    `${declaration.getText(source)}; return stringifyRegExpWithFlags(regex, refs);`,
    ['regex', 'refs'],
  ) as (regex: RegExp, refs: object) => string;
}

describe.each([
  '@openrouter/ai-sdk-provider',
  '@openrouter/ai-sdk-provider/internal',
  '@ai-sdk/provider-utils',
])('pinned converter in %s', (entry) => {
  it('refuses multiline flag expansion while preserving default and i/s semantics', () => {
    const convert = converter(entry);
    expect(() => convert(/^hello$/m, { applyRegexFlags: true })).toThrow(
      'Multiline regex flag expansion is unsupported',
    );
    expect(convert(/^hello$/m, { applyRegexFlags: false })).toBe('^hello$');
    const pattern = new RegExp(convert(/^a.b$/is, { applyRegexFlags: true }));
    expect(pattern.test('A\nB')).toBe(true);
    expect(pattern.test('acbd')).toBe(false);
  });
});

it.each([
  '@ai-sdk/provider-utils/experimental-decision',
  '@ai-sdk/provider-utils/experimental-evaluation',
  '@ai-sdk/provider-utils/experimental-extraction',
])('uses the shared JSON parser without a private schema converter in %s', (entry) => {
  const text = readFileSync(sdkRequire.resolve(entry), 'utf8');
  expect(text).toContain(
    'import { safeParseJSON as sharedSafeParseJSON } from "@ai-sdk/provider-utils"',
  );
  expect(text).toContain('await sharedSafeParseJSON({ text })');
  expect(text).not.toContain('stringifyRegExpWithFlags');
  expect(text).not.toMatch(/\?<[=!]/u);
});

type Adapter = (
  schema: unknown,
  options?: { useReferences: boolean },
) => { readonly jsonSchema: unknown; validate(value: unknown): Promise<unknown> };

// Expose the private adapters only in the test module, so the vendored v3 implementation
// remains an independent oracle for the peer converter used by the production build.
function openRouterAdapters(entry: string) {
  const file = require.resolve(entry);
  const source = readFileSync(file, 'utf8');
  const { code } = transformSync(
    `${source}\nexport { zodSchema as adapt, zod3Schema as prior, zod4Schema as localV4 };`,
    { format: 'cjs' },
  );
  const module = { exports: {} as { adapt: Adapter; prior: Adapter; localV4: Adapter } };
  const peer = vi.fn(zodSchema);
  const load = createRequire(file);
  const execute = compileFunction(code, ['module', 'exports', 'require']) as (
    target: typeof module,
    exports: typeof module.exports,
    resolve: (id: string) => unknown,
  ) => void;
  execute(module, module.exports, (id) =>
    id === 'ai' ? { zodSchema: peer } : (load(id) as unknown),
  );
  return { ...module.exports, peer };
}

describe.each(['@openrouter/ai-sdk-provider', '@openrouter/ai-sdk-provider/internal'])(
  'schema conversion in %s',
  (entry) => {
    it('shares v3 conversion with the SDK and preserves schema bytes and validation', async () => {
      const { adapt, prior, localV4, peer } = openRouterAdapters(entry);
      const row = legacy.object({
        email: legacy.string().email(),
        name: legacy.string().transform((name) => name.trim()),
      });
      const schema = legacy.object({ first: row, second: row.optional() });
      for (const options of [undefined, { useReferences: false }, { useReferences: true }]) {
        const shared = adapt(schema, options);
        const original = prior(schema, options);
        expect(peer).toHaveBeenLastCalledWith(schema, options);
        expect(JSON.stringify(shared.jsonSchema)).toBe(JSON.stringify(original.jsonSchema));
        for (const value of [
          { first: { email: 'person@example.com', name: ' Sample ' } },
          { first: { email: 'invalid', name: 7 } },
        ]) {
          // Zod errors carry bound methods and stacks. Their serialized issues describe the failure.
          expect(JSON.stringify(await shared.validate(value))).toBe(
            JSON.stringify(await original.validate(value)),
          );
        }
      }
      const recursive: legacy.ZodType<{ child?: unknown }> = legacy.lazy(() =>
        legacy.object({ child: recursive.optional() }),
      );
      const refs = { useReferences: true };
      expect(JSON.stringify(adapt(recursive, refs).jsonSchema)).toBe(
        JSON.stringify(prior(recursive, refs).jsonSchema),
      );
      peer.mockClear();
      const modern = current.object({ value: current.string().min(1) });
      expect(adapt(modern).jsonSchema).toEqual(localV4(modern).jsonSchema);
      expect(peer).not.toHaveBeenCalled();
    });
  },
);

it.each(['ai', '@openrouter/ai-sdk-provider', '@openrouter/ai-sdk-provider/internal'])(
  'initializes the SDK and both OpenRouter exports when %s is imported first',
  async (first) => {
    if (!Platform.isDesktop) throw new Error('ESM initialization checks require desktop APIs');
    const { spawnSync } = await import('node:child_process');
    const script = `
      import assert from 'node:assert/strict';
      await import(process.argv[1]);
      const { zodSchema } = await import('ai');
      const { createOpenRouter } = await import('@openrouter/ai-sdk-provider');
      const { OpenRouterChatLanguageModel } = await import('@openrouter/ai-sdk-provider/internal');
      assert.equal(typeof zodSchema, 'function');
      assert.equal(typeof OpenRouterChatLanguageModel, 'function');
      assert.equal(createOpenRouter({ apiKey: 'fixture' })('fixture/model').modelId, 'fixture/model');
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, first], {
      encoding: 'utf8',
      timeout: CHILD_PROCESS_TIMEOUT_MS,
    });
    expect(result.status, result.stderr).toBe(0);
  },
  CHILD_PROCESS_TIMEOUT_MS,
);
