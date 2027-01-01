// @vitest-environment node
import ts from 'typescript';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  collectStorageAccesses,
  STORAGE_AUTHORIZATIONS,
  storageAuthorityViolations,
} from './architecture/storageAuthority';
import { TYPESCRIPT_PROGRAM_TIMEOUT_MS } from './support/timeouts';

const ROOT = ts.sys.resolvePath(`${import.meta.dirname}/..`);
function repoFile(file: string): string {
  return `${ROOT}/${file}`;
}
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2021,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};
const prelude =
  "import { App, Plugin, Vault as NoteVault, TFile } from 'obsidian';\ndeclare const app: App, plugin: Plugin, file: TFile;\n";
const denied = [
  ["await app.vault.adapter.write('a.md', 'text');", 'DataAdapter.write'],
  ["declare const view: import('obsidian').MarkdownView; await view.save();", 'TextFileView.save'],
  ["await app.vault.adapter.append('a.md', 'text');", 'DataAdapter.append'],
  ["await app.vault.adapter.process('a.md', text => text);", 'DataAdapter.process'],
  ["await app.vault.adapter.remove('a.md');", 'DataAdapter.remove'],
  ["await app.vault.adapter.copy('a.md', 'b.md');", 'DataAdapter.copy'],
  ["await app.vault.adapter.rename('a.md', 'b.md');", 'DataAdapter.rename'],
  ["await app.vault.adapter.trashLocal('a.md');", 'DataAdapter.trashLocal'],
  ["await app.vault.adapter.mkdir('folder');", 'DataAdapter.mkdir'],
  ['await app.fileManager.processFrontMatter(file, () => {});', 'FileManager.processFrontMatter'],
  ["const writer: NoteVault = app.vault; await writer.create('a.md', '- [ ] x');", 'Vault.create'],
  ["await app.vault['modify'](file, 'text');", 'Vault.modify'],
  ["await app.vault?.['append']?.(file, 'text');", 'Vault.append'],
  ['await app.vault.process(file, text => text);', 'Vault.process'],
  ['const extracted = app.vault.modify;', 'Vault.modify'],
  ['const bound = app.vault.process.bind(app.vault);', 'Vault.process'],
  ['const { create: extracted } = app.vault;', 'Vault.create'],
  ["const { ['append']: extracted } = app.vault.adapter;", 'DataAdapter.append'],
  ['await plugin.saveData({});', 'Plugin.saveData'],
  ['const extracted = plugin["saveData"];', 'Plugin.saveData'],
  [
    'declare const optionalVault: NoteVault | undefined; await optionalVault?.["modify"]?.(file, "text");',
    'Vault.modify',
  ],
  ['await app.fileManager.trashFile(file);', 'FileManager.trashFile'],
  ["await app.fileManager['trashFile'](file);", 'FileManager.trashFile'],
  ['const extracted = app.fileManager.trashFile;', 'FileManager.trashFile'],
  ['const bound = app.fileManager.trashFile.bind(app.fileManager);', 'FileManager.trashFile'],
  ["app.secretStorage.setSecret('other', 'value');", 'SecretStorage.setSecret'],
  ["app.secretStorage.getSecret('other');", 'SecretStorage.getSecret'],
  ['app.secretStorage.listSecrets();', 'SecretStorage.listSecrets'],
  ["app.saveLocalStorage('other', {});", 'App.saveLocalStorage'],
  ['const { saveLocalStorage: save } = app;', 'App.saveLocalStorage'],
  ['const { trashFile: extracted } = app.fileManager;', 'FileManager.trashFile'],
  ["const { ['trashFile']: extracted } = app.fileManager;", 'FileManager.trashFile'],
] as const;
const assignmentExtractions = [
  ["let write: NoteVault['modify'];\n({ modify: write } = app.vault);", 'Vault.modify', 4],
  [
    "const writer = app.vault; let create: NoteVault['create'];\n({ ['create']: create } = writer);",
    'Vault.create',
    4,
  ],
  ["let append: NoteVault['append'];\n({ append } = app.vault);", 'Vault.append', 4],
  [
    "let write: App['vault']['adapter']['write'];\n({ write } = app.vault.adapter);",
    'DataAdapter.write',
    4,
  ],
  ["let save: Plugin['saveData'];\n({ ['saveData']: save } = plugin);", 'Plugin.saveData', 4],
  ["let write: NoteVault['modify'];\n({ vault: { modify: write } } = app);", 'Vault.modify', 13],
] as const;
const safe = `
await app.vault.cachedRead(file);
await app.vault.adapter.read('a.md');
await app.vault.createFolder('folder');
await app.vault.createBinary('image.png', new ArrayBuffer(0));
const port = { write: async (_path: string, _data: string) => {} };
await port.write('state.json', '{}');
const transformer = { process: (text: string) => text, create: () => {}, saveData: () => {} };
transformer.process('text'); transformer.create(); transformer.saveData();
const tasks = { execute: async (_command: { type: 'delete' }) => {} };
await tasks.execute({ type: 'delete' });
const element = document.createElement('div'); element.append('text');
new Map<string, string>().delete('key');
let read: NoteVault['read']; ({ read } = app.vault);
let create: () => void; ({ ['create']: create } = transformer);
let write: (path: string, data: string) => Promise<void>;
const portAlias = port; ({ write } = portAlias);
const unrelated = { nested: transformer }; ({ nested: { create } } = unrelated);
const ordinaryObject = { modify: 'not an assignment pattern' };
void ordinaryObject;

`;
// These source-shaped fixtures independently enumerate the audited operation owners.
const allowed = [
  ['src/ui/noteTasks/target.ts', 'EditorNote', 'save', 'TextFileView.save'],
  ['src/mcp/settings.ts', 'McpService', 'storeHistory', 'App.saveLocalStorage'],
  ['src/mcp/settings.ts', 'McpService', 'retireLegacy', 'App.saveLocalStorage'],
  ['src/mcp/settings.ts', 'McpService', 'issue', 'SecretStorage.setSecret'],
  ['src/mcp/settings.ts', 'McpService', 'readToken', 'SecretStorage.getSecret'],
  ['src/ai/providers/ChatGptPlan.ts', 'ChatGptPlan', 'write', 'SecretStorage.setSecret'],
  ['src/ai/providers/ChatGptPlan.ts', 'ChatGptPlan', 'read', 'SecretStorage.getSecret'],
  ['src/ai/providers/ProviderSecrets.ts', 'ProviderSecrets', 'store', 'SecretStorage.setSecret'],
  ['src/ai/providers/ProviderSecrets.ts', 'ProviderSecrets', 'read', 'SecretStorage.getSecret'],
  [
    'src/tasks/infrastructure/obsidian/ObsidianTaskRepository.ts',
    'ObsidianTaskRepository',
    'cleanupEmptyTaskNote_abyssPrivate',
    'FileManager.trashFile',
  ],
  [
    'src/notes/NoteApplicationService.ts',
    'NoteApplicationService',
    'commitPreparedSection',
    'Vault.process',
  ],
  ['src/projects/ProjectManager.ts', 'ProjectManager', 'updateIntegrationProject', 'Vault.process'],
  ['src/notes/NoteTemplateService.ts', 'NoteTemplateService', 'commitStaticNote', 'Vault.create'],
  ['src/projects/ProjectManager.ts', 'ProjectManager', 'applyEditsGuarded', 'Vault.process'],
  ['src/projects/ProjectManager.ts', 'ProjectManager', 'createProjectFile', 'Vault.process'],
  ['src/projects/ProjectManager.ts', 'ProjectManager', 'writeStatusRename', 'Vault.process'],
  ['src/projects/ProjectManager.ts', 'ProjectManager', 'restoreStatusRename', 'Vault.process'],
  ['src/notes/NoteTemplateService.ts', 'NoteTemplateService', 'createPreparedNote', 'Vault.create'],
  ['src/notes/NoteTemplateService.ts', 'NoteTemplateService', 'applyTemplate', 'Vault.process'],
  ['src/tags/TagManager.ts', 'TagManager', 'applyVaultRenames', 'Vault.process'],
  [
    'src/tasks/infrastructure/obsidian/ObsidianTaskRepository.ts',
    'ObsidianTaskRepository',
    'processFile_abyssPrivate',
    'Vault.process',
  ],
] as const;

// Every program in this file has the same options, so a file read from disk is parsed once and
// shared: a syntax tree is a pure function of its text and options, and each program still
// type-checks on its own checker. Fixture texts are never cached; they shadow the disk.
const diskFiles = new Map<string, ts.SourceFile | undefined>();
function programHost(sources: ReadonlyMap<string, string>): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, version, onError, shouldCreateNewSourceFile) => {
    const source = sources.get(fileName);
    if (source !== undefined) return ts.createSourceFile(fileName, source, version, true);
    if (!diskFiles.has(fileName)) {
      diskFiles.set(fileName, original(fileName, version, onError, shouldCreateNewSourceFile));
    }
    return diskFiles.get(fileName);
  };
  return host;
}

function fixtureProgram(sources: ReadonlyMap<string, string>): ts.Program {
  const program = ts.createProgram([...sources.keys()], options, programHost(sources));
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length > 0) {
    throw new Error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => ROOT,
        getCanonicalFileName: (name) => name,
        getNewLine: () => '\n',
      }),
    );
  }
  return program;
}

let program: ts.Program;
const sourceMap = new Map<string, string>();
for (const [index, [source]] of denied.entries()) {
  sourceMap.set(repoFile(`src/ui/storage-probe-${index}.ts`), prelude + source);
}
sourceMap.set(repoFile('src/ui/storage-safe.ts'), prelude + safe);
sourceMap.set(
  repoFile('src/tasks/infrastructure/obsidian/taskHierarchyTransaction.ts'),
  `${prelude}
export async function taskHierarchyTransaction(): Promise<void> {
  await app.vault.process(file, content => content);
}
`,
);
sourceMap.set(
  repoFile('src/tasks/infrastructure/obsidian/hierarchy-capability-probe.ts'),
  `${prelude}
declare const processFile: (file: TFile, transform: (content: string) => string) => Promise<void>;
await processFile(file, content => content);
`,
);

for (const [index, [source]] of assignmentExtractions.entries()) {
  sourceMap.set(repoFile(`src/ui/storage-assignment-${index}.ts`), prelude + source);
}

// Unrelated property traffic must not trigger whole-program semantic resolution.
const workProbe = `${prelude}let write: NoteVault['modify'];
({ vault: { modify: write } } = app);
`;
sourceMap.set(repoFile('src/ui/storage-work-base.ts'), workProbe);
sourceMap.set(
  repoFile('src/ui/storage-work-noisy.ts'),
  workProbe +
    Array.from(
      { length: 40 },
      () => `{
        const { vault: reader } = app;
        const { cachedRead: read } = reader;
        void reader.cachedRead;
        void reader['read'];
        let vault: NoteVault;
        ({ vault } = app);
        let cachedRead: NoteVault['cachedRead'];
        ({ vault: { cachedRead } } = app);
        const value = { nested: { label: 'ignored' } };
        void value.nested.label;
      }`,
    ).join('\n'),
);

// Use each real class name once, with all authorized methods grouped in it.
for (const [file, className] of allowed) {
  const methods = allowed
    .filter(([candidate]) => candidate === file)
    .map(([, , method, api]) => {
      const statements = {
        'TextFileView.save': "await (null as unknown as import('obsidian').MarkdownView).save();",
        'App.saveLocalStorage': "app.saveLocalStorage('abyss-tasks-mcp', {});",
        'SecretStorage.setSecret':
          "app.secretStorage.setSecret('abyss-tasks-openai-api-key', 'synthetic');",
        'SecretStorage.getSecret': "app.secretStorage.getSecret('abyss-tasks-openai-api-key');",
        'FileManager.trashFile': 'await app.fileManager.trashFile(file);',
        'Vault.create': "await app.vault.create('a.md', '');",
        'Vault.process': 'await app.vault.process(file, text => text);',
      };
      const statement = statements[api];
      const body =
        method === 'processFile_abyssPrivate'
          ? `const work = async () => { ${statement} }; await work();`
          : statement;
      return `async ${method}() { ${body} }`;
    });
  sourceMap.set(repoFile(file), `${prelude}export class ${className} { ${methods.join('\n')} }`);
}
sourceMap.set(
  repoFile('src/languages/ObsidianLocaleStorage.ts'),
  `${prelude}
export class ObsidianLocaleStorage {
  async ensureDirectory() {
    await app.vault.adapter.mkdir('locales');
  }
  async replace() {
    await app.vault.adapter.write('locales/ru.json', '{}');
    await app.vault.adapter.process('locales/ru.json', previous => previous);
  }
  async remove() {
    await app.vault.adapter.remove('locales/zh.json');
  }
}`,
);
sourceMap.set(
  repoFile('src/rules/ObsidianRuleStorage.ts'),
  `${prelude}
export class ObsidianRuleStorage {
  async replace() {
    await app.vault.adapter.write('rules.json', '{}');
    await app.vault.adapter.process('rules.json', previous => previous);
  }
  async moveLegacy() {
    await app.vault.adapter.rename('automation.json', 'automation.json.migrating');
  }
  async copyMissing() {
    await app.vault.adapter.copy('automation.json', 'rules.json');
  }
  async finishMigration() {
    await app.vault.adapter.trashLocal('automation.json.migrating');
  }
}`,
);
sourceMap.set(
  repoFile('src/main.ts'),
  `${prelude}
export class TaskCalendarPlugin extends Plugin {
  commandSessionStorage() {
    const adapter = this.app.vault.adapter;
    const ensureDirectory = async () => { await adapter.mkdir('sessions'); };
    return {
      write: async () => { await ensureDirectory(); await adapter.write('session.json', '{}'); await adapter.process('session.json', text => text); },
      remove: async () => { await adapter.remove('session.json'); },
      clearLegacy: () => this.app.saveLocalStorage('abyss-tasks:command-sessions:v1', null),
    };
  }
  persistencePort() {
    const adapter = this.app.vault.adapter;
    return {
      saveStatic: (data: unknown) => this.saveData(data),
      state: { write: (path: string, data: string) => adapter.write(path, data) },
    };
  }
}`,
);

beforeAll(() => {
  program = fixtureProgram(sourceMap);
}, TYPESCRIPT_PROGRAM_TIMEOUT_MS);
function accesses(file: string) {
  const source = program.getSourceFile(repoFile(file));
  if (source === undefined) throw new Error(`Missing fixture ${file}`);
  return collectStorageAccesses(program, [source]);
}

describe('resolved Obsidian storage authority', () => {
  it.each(denied.map(([source, api], index) => ({ source, api, index })))(
    'rejects $api in $source',
    ({ api, index }) => {
      const file = `src/ui/storage-probe-${index}.ts`;
      const found = accesses(file);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ file, api, owner: '<module>', line: 3 });
      expect(storageAuthorityViolations(found, [])).toHaveLength(1);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it.each(
    assignmentExtractions.map(([source, api, column], index) => ({ source, api, column, index })),
  )(
    'rejects assignment extraction $api in $source',
    ({ api, column, index }) => {
      const file = `src/ui/storage-assignment-${index}.ts`;
      const found = accesses(file);
      expect(found).toEqual([{ file, api, owner: '<module>', line: 4, column }]);
      expect(storageAuthorityViolations(found, [])).toEqual([
        `storage/unauthorized ${file}:4:${column} <module> ${api}`,
      ]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'reports a stable source span and diagnostic ID',
    () => {
      const found = accesses('src/ui/storage-probe-0.ts');
      expect(found).toEqual([
        {
          file: 'src/ui/storage-probe-0.ts',
          line: 3,
          column: 7,
          api: 'DataAdapter.write',
          owner: '<module>',
        },
      ]);
      expect(storageAuthorityViolations(found, [])).toEqual([
        'storage/unauthorized src/ui/storage-probe-0.ts:3:7 <module> DataAdapter.write',
      ]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'accepts reads, provisioning of folders/binary files, ports and unrelated method names',
    () => {
      expect(accesses('src/ui/storage-safe.ts')).toEqual([]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'keeps hierarchy writes on the injected capability instead of granting another Vault.process owner',
    () => {
      const found = accesses('src/tasks/infrastructure/obsidian/taskHierarchyTransaction.ts');
      expect(found).toMatchObject([{ api: 'Vault.process', owner: 'taskHierarchyTransaction' }]);
      expect(storageAuthorityViolations(found, [])).toHaveLength(1);
      expect(accesses('src/tasks/infrastructure/obsidian/hierarchy-capability-probe.ts')).toEqual(
        [],
      );
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'accepts every exact current owner, including the named persistence callbacks',
    () => {
      const found = [
        ...new Set([
          ...allowed.map(([file]) => file),
          'src/main.ts',
          'src/rules/ObsidianRuleStorage.ts',
          'src/languages/ObsidianLocaleStorage.ts',
        ]),
      ].flatMap(accesses);
      expect(found).toHaveLength(37);
      expect(storageAuthorityViolations(found, STORAGE_AUTHORIZATIONS)).toEqual([]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it('rejects stale, duplicate and unreasoned authorizations and extra references in an owner', () => {
    const access = {
      file: 'src/main.ts',
      owner: 'TaskCalendarPlugin.persistencePort.saveStatic',
      api: 'Plugin.saveData',
      line: 1,
      column: 1,
    };
    const authorization = {
      file: access.file,
      owner: access.owner,
      api: access.api,
      reason: 'Static preferences port.',
    };
    expect(storageAuthorityViolations([], [authorization])).toEqual([
      'storage/stale src/main.ts#TaskCalendarPlugin.persistencePort.saveStatic#Plugin.saveData',
    ]);
    expect(storageAuthorityViolations([access], [authorization, authorization])).toEqual([
      'storage/duplicate src/main.ts#TaskCalendarPlugin.persistencePort.saveStatic#Plugin.saveData',
    ]);
    expect(storageAuthorityViolations([access], [{ ...authorization, reason: ' ' }])).toEqual([
      'storage/missing-reason src/main.ts#TaskCalendarPlugin.persistencePort.saveStatic#Plugin.saveData',
    ]);
    expect(storageAuthorityViolations([access, { ...access, line: 2 }], [authorization])).toEqual([
      'storage/unauthorized src/main.ts:2:1 TaskCalendarPlugin.persistencePort.saveStatic Plugin.saveData',
    ]);
    expect(
      storageAuthorityViolations(
        [{ ...access, owner: 'TaskCalendarPlugin.render' }],
        [authorization],
      ),
    ).toHaveLength(2);
  });

  it.each([
    [
      'src/notes/NoteApplicationService.ts',
      'otherSection',
      'await app.vault.process(file, text => text);',
    ],
    [
      'src/notes/NoteApplicationService.ts',
      'commitPreparedSection',
      "await app.vault.modify(file, 'whole note');",
    ],
    [
      'src/notes/NoteApplicationService.ts',
      'otherSection',
      'const extracted = app.vault.process; void extracted;',
    ],
    [
      'src/integrations/noteApi.ts',
      'commitPreparedSection',
      'await app.vault.process(file, text => text);',
    ],
    [
      'src/languages/ObsidianLocaleStorage.ts',
      'replace',
      "await app.vault.adapter.remove('locales/ru.json');",
      'ObsidianLocaleStorage',
    ],
    [
      'src/languages/ObsidianLocaleStorage.ts',
      'remove',
      "await app.vault.adapter.write('locales/ru.json', '{}');",
      'ObsidianLocaleStorage',
    ],
    [
      'src/rules/ObsidianRuleStorage.ts',
      'replace',
      "await app.vault.adapter.remove('rules.json');",
      'ObsidianRuleStorage',
    ],
    [
      'src/rules/ObsidianRuleStorage.ts',
      'moveLegacy',
      "await app.vault.adapter.write('automation.json', 'other');",
      'ObsidianRuleStorage',
    ],
  ])(
    'rejects adjacent storage authority %s#%s',
    (path, method, statement, owner = 'NoteApplicationService') => {
      const source = `${prelude}class ${owner} { async ${method}(): Promise<void> { ${statement} } }`;
      const candidate = fixtureProgram(new Map([[repoFile(path), source]]));
      const sourceFile = candidate.getSourceFile(repoFile(path));
      if (sourceFile === undefined) throw new Error('Missing fixture');
      const found = collectStorageAccesses(candidate, [sourceFile]);
      expect(
        storageAuthorityViolations(found, STORAGE_AUTHORIZATIONS).filter((message) =>
          message.startsWith('storage/unauthorized'),
        ),
      ).not.toEqual([]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'fails fixture setup on unresolved types or malformed syntax',
    () => {
      expect(() =>
        fixtureProgram(
          new Map([
            [
              repoFile('test/broken-storage.ts'),
              "import { MissingVault } from 'obsidian'; declare const vault: MissingVault; vault.write();",
            ],
          ]),
        ),
      ).toThrow(/MissingVault/u);
      expect(() =>
        fixtureProgram(new Map([[repoFile('test/broken-storage.ts'), 'const = ;']])),
      ).toThrow(/TS1134/u);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'bounds semantic work independently of unrelated property traffic',
    () => {
      const checker = program.getTypeChecker();
      const lookups = [
        vi.spyOn(checker, 'getSymbolAtLocation'),
        vi.spyOn(checker, 'getPropertyOfType'),
        vi.spyOn(checker, 'getTypeAtLocation'),
        vi.spyOn(checker, 'getTypeOfSymbolAtLocation'),
        vi.spyOn(checker, 'getNonNullableType'),
      ];
      const work = ['base', 'noisy'].map((variant) => {
        for (const lookup of lookups) lookup.mockClear();
        const file = `src/ui/storage-work-${variant}.ts`;
        expect(accesses(file)).toEqual([
          { file, api: 'Vault.modify', owner: '<module>', line: 4, column: 13 },
        ]);
        return lookups.reduce((total, lookup) => total + lookup.mock.calls.length, 0);
      });
      expect(work[0]).toBeGreaterThan(0);
      expect(work[1]).toBe(work[0]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );

  it(
    'keeps the real source inventory exact and reasoned',
    () => {
      const files = ts.sys.readDirectory(repoFile('src'), ['.ts']);
      const sourceProgram = ts.createProgram(files, options, programHost(new Map()));
      const sourceFiles = sourceProgram
        .getSourceFiles()
        .filter((source) => files.includes(source.fileName));
      expect(
        sourceFiles
          .filter((source) => source.text !== ts.sys.readFile(source.fileName))
          .map((source) => source.fileName),
      ).toEqual([]);
      const found = collectStorageAccesses(sourceProgram, sourceFiles);
      expect(found).toHaveLength(37);
      expect(storageAuthorityViolations(found, STORAGE_AUTHORIZATIONS)).toEqual([]);
    },
    TYPESCRIPT_PROGRAM_TIMEOUT_MS,
  );
});
