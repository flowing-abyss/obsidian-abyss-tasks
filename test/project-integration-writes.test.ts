import { TFile } from 'obsidian';
import { afterEach, expect, it, vi } from 'vitest';
import { NoteTemplateService } from '../src/notes/NoteTemplateService';
import { ProjectManager } from '../src/projects/ProjectManager';
import { createProjectIntegrationReads } from '../src/projects/projectIntegration';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { CanonicalNoteTaskProtection } from '../src/tasks/infrastructure/obsidian/NoteTaskProtection';
import { runTaskTemplateProvision } from '../src/tasks/infrastructure/obsidian/taskFileMutationQueue';
import {
  deferred,
  expectDefined,
  flushMicrotasks,
  metadataChangedEmitter,
  useRealMoment,
} from './helpers';
import { installTemplater } from './support/installTemplater';
import { publicApiHarness } from './support/publicApiHarness';

useRealMoment();
afterEach(() => vi.restoreAllMocks());
const path = 'P.md';
const original = '---\nstatus: Old\nkeep: other\n---\n#project\n';
async function harness(files: Record<string, string> = { [path]: original }) {
  const h = await publicApiHarness(files, {
    index: {
      excludePath: (path) => path.startsWith('Ignored/'),
      excludeSource: (source) => source.tags.includes('#private'),
    },
  });
  const settings = structuredClone(DEFAULT_SETTINGS);
  const projects = settings.projects;
  Object.assign(projects, {
    membershipQuery: '#project',
    statusProperty: 'status',
    startProperty: 'start',
    endProperty: 'end',
    statuses: [{ id: 'active', name: 'Active', onLeftPanel: true }],
    defaultStatusId: 'active',
    createFolder: 'Projects',
    taskInsertionSection: '## Tasks',
    propertyDefinitionsVersion: 1,
    propertyDefinitions: {
      'property:Budget': { type: 'number' },
      'property:tags': { type: 'tags' },
    },
  });
  const sources = h.index.projectSources();
  const reads = createProjectIntegrationReads(sources, () => projects);
  const manager = new ProjectManager(h.app, settings, new NoteTemplateService(h.app), h.service);
  const writes = manager.integrationWrites(
    reads,
    sources,
    new CanonicalNoteTaskProtection(h.app, h.index, h.authority),
    {
      provisionTemplate: (path, work) => runTaskTemplateProvision(h.app, path, work),
      observation: () => h.reads.capture(),
    },
  );
  function proof() {
    const result = reads.summary(path);
    if (result.type !== 'ok') throw new Error(result.reason);
    return expectDefined(result.value);
  }
  return { ...h, projects, reads, writes, proof };
}
const budget = { fieldId: 'property:budget', value: 0 };
it('updates status and fields together, retaining spelling, zero, unrelated keys and body', async () => {
  const h = await harness();
  try {
    const result = await h.writes.update(h.proof(), { statusId: 'active', fields: [budget] });
    expect(result).toMatchObject({ outcome: 'changed', effects: 'committed', project: { path } });
    expect(await h.read(path)).toBe('---\nstatus: Active\nkeep: other\nBudget: 0\n---\n#project\n');
    expect(h.reads.get(path)).toMatchObject({
      value: { status: { state: 'configured', id: 'active' } },
    });
  } finally {
    h.dispose();
  }
});
it('preserves exact source bytes for a guarded absent clear without YAML', async () => {
  const h = await harness({ [path]: '#project\r\n' });
  try {
    expect(
      await h.writes.update(h.proof(), { statusId: null, fields: [{ ...budget, value: null }] }),
    ).toMatchObject({ outcome: 'noop', effects: 'unchanged' });
    expect(await h.read(path)).toBe('#project\r\n');
  } finally {
    h.dispose();
  }
});
it.each([
  [
    'inverted dates',
    original,
    [
      { fieldId: 'start', value: '2027-01-01' },
      { fieldId: 'end', value: '2026-01-01' },
    ],
  ],
  ['authored null', original.replace('keep: other', 'budget: null'), [budget]],
  ['ambiguous spelling', original.replace('keep: other', 'budget: 1\nBudget: 2'), [budget]],
  ['wrong assignment', original, [{ ...budget, value: false }]],
  ['duplicate physical cell', original, [budget, { ...budget, fieldId: 'property:Budget' }]],
  ['ambiguous status', original.replace('status: Old', 'status: [Old]'), [budget]],
  ['private candidate', original, [{ fieldId: 'property:tags', value: ['private'] }]],
  [
    'lost membership',
    original.replace('keep: other', 'tags: [project]').replace('#project', 'body'),
    [{ fieldId: 'property:tags', value: null }],
  ],
] as const)('rejects %s before changing any metadata', async (_label, content, fields) => {
  const h = await harness({ [path]: content });
  try {
    expect(await h.writes.update(h.proof(), { statusId: 'active', fields })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
    });
    expect(await h.read(path)).toBe(content);
  } finally {
    h.dispose();
  }
});
it.each(['status rename', 'binding', 'replacement', 'live YAML', 'definitions version'])(
  'rechecks %s at Vault.process',
  async (race) => {
    const h = await harness();
    try {
      const vault = h.app.vault,
        process = vault.process.bind(vault);
      vi.spyOn(vault, 'process').mockImplementationOnce(async (file, transform) => {
        if (race === 'status rename') expectDefined(h.projects.statuses[0]).name = 'Changed';
        if (race === 'binding') h.projects.statusProperty = 'renamed';
        if (race === 'definitions version') h.projects.propertyDefinitionsVersion = 99;
        if (race === 'live YAML') await vault.modify(file, '---\nkey: [\n---\n#project');
        if (race === 'replacement') {
          await vault.rename(file, 'old.md');
          await vault.create(path, original);
        }
        return process(file, transform);
      });
      expect(
        await h.writes.update(h.proof(), { statusId: 'active', fields: [budget] }),
      ).toMatchObject({ outcome: 'failed', effects: 'unchanged' });
      expect(await h.read(path)).not.toContain('Budget: 0');
    } finally {
      h.dispose();
    }
  },
);
it('creates final permitted template bytes and reconciles the actual suffixed file', async () => {
  const h = await harness({ 'templates/p.md': '# {{title}} {{date}}\n', 'Projects/A.md': 'keep' });
  try {
    h.projects.templatePath = 'templates/p.md';
    expect(
      await h.writes.create({
        name: 'A',
        fields: [budget, { fieldId: 'property:tags', value: ['project'] }],
      }),
    ).toMatchObject({
      outcome: 'changed',
      effects: 'committed',
      project: { path: 'Projects/A 2.md' },
    });
    expect(await h.read('Projects/A 2.md')).toMatch(/Budget: 0[\s\S]*# A \d{4}-\d{2}-\d{2}/u);
    expect(await h.read('Projects/A.md')).toBe('keep');
  } finally {
    h.dispose();
  }
});
it.each(['private', 'executable', 'nonmember', 'malformed'])(
  'rejects a %s creation before folder provisioning',
  async (kind) => {
    const body =
      {
        private: '#private #project',
        executable: '<% command %> #project',
        nonmember: 'other',
        malformed: '---\nkey: [\n---\n#project',
      }[kind] ?? '';
    const h = await harness({ 'template.md': body });
    try {
      h.projects.templatePath = 'template.md';
      expect(await h.writes.create({ name: 'New' })).toMatchObject({
        outcome: 'failed',
        effects: 'unchanged',
      });
      expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
    } finally {
      h.dispose();
    }
  },
);
it.each(['replaced', 'edited', 'excluded', 'config', 'collision'])(
  'checks %s template or destination after provisioning',
  async (race) => {
    const h = await harness({ 'template.md': '#project' });
    try {
      h.projects.templatePath = 'template.md';
      const vault = h.app.vault,
        make = vault.createFolder.bind(vault);
      vi.spyOn(vault, 'createFolder').mockImplementationOnce(async (folder) => {
        const result = await make(folder);
        const template = vault.getFileByPath('template.md');
        if (!(template instanceof TFile)) throw new Error('Missing template');
        if (race === 'replaced') {
          await vault.rename(template, 'old.md');
          await vault.create('template.md', '#project');
        }
        if (race === 'edited') await vault.modify(template, '#project edit');
        if (race === 'excluded') await h.external('template.md', '#private #project');
        if (race === 'config') Object.assign(h.projects, { createFolder: 'Other' });
        if (race === 'collision') await vault.create('Projects/New.md', 'other');
        return result;
      });
      expect(await h.writes.create({ name: 'New' })).toMatchObject({
        outcome: 'failed',
        effects: 'partial',
      });
      if (race === 'collision') expect(await h.read('Projects/New.md')).toBe('other');
      else expect(vault.getFileByPath('Projects/New.md')).toBeNull();
    } finally {
      h.dispose();
    }
  },
);

it('honors default, fallback and explicit null while preserving literal titles', async () => {
  const h = await harness({ 'template.md': '---\nstatus: FromTemplate\n---\n#project {{title}}' });
  try {
    h.projects.templatePath = 'template.md';
    h.projects.statuses.push({ id: 'later', name: 'Later', onLeftPanel: true });
    h.projects.defaultStatusId = 'later';
    expect(await h.writes.create({ name: 'Default' })).toMatchObject({
      project: { status: { state: 'configured', id: 'later' } },
    });
    h.projects.defaultStatusId = '';
    expect(await h.writes.create({ name: 'Fallback' })).toMatchObject({
      project: { status: { state: 'configured', id: 'active' } },
    });
    expect(await h.writes.create({ name: 'Budget $&', statusId: null })).toMatchObject({
      project: { status: { state: 'absent' } },
    });
    expect(await h.read('Projects/Budget $&.md')).toContain('#project Budget $&');
  } finally {
    h.dispose();
  }
});
it('keeps an unobserved template edit from provisioning folders', async () => {
  const h = await harness({ 'template.md': '#project' });
  try {
    h.projects.templatePath = 'template.md';
    const vault = h.app.vault,
      read = vault.read.bind(vault);
    vi.spyOn(vault, 'read').mockImplementation((file) =>
      file.path === 'template.md' ? Promise.resolve('#private') : read(file),
    );
    expect(await h.writes.create({ name: 'New' })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
    });
    expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
  } finally {
    h.dispose();
  }
});

it.each([1, 2])(
  'rejects a native template change during verification read %s before metadata delivery',
  async (at) => {
    const h = await harness({ 'template.md': '#project' });
    try {
      h.projects.templatePath = 'template.md';
      const vault = h.app.vault,
        read = vault.read.bind(vault);
      let count = 0;
      vi.spyOn(vault, 'read').mockImplementation(async (file) => {
        const old = await read(file);
        if (file.path === 'template.md' && ++count === at) {
          const next = '#private #project';
          await vault.adapter.write(file.path, next);
          file.stat = { ...file.stat, size: next.length, mtime: file.stat.mtime + 1 };
        }
        return old;
      });
      expect(await h.writes.create({ name: 'New' })).toMatchObject({
        outcome: 'failed',
        effects: at === 1 ? 'unchanged' : 'partial',
      });
      expect(vault.getFileByPath('Projects/New.md')).toBeNull();
      expect(h.reads.get('template.md')).toMatchObject({ type: 'error', reason: 'incomplete' });
    } finally {
      h.dispose();
    }
  },
);

it('keeps a rejected update unknown when native readback of its original bytes is superseded', async () => {
  const h = await harness();
  try {
    const vault = h.app.vault,
      read = vault.read.bind(vault);
    vi.spyOn(vault, 'process').mockImplementationOnce(async (file, transform) => {
      transform(await read(file));
      vi.spyOn(vault, 'read').mockImplementationOnce(async (target) => {
        const old = await read(target);
        const next = '#private #project';
        await vault.adapter.write(target.path, next);
        target.stat = { ...target.stat, size: next.length, mtime: target.stat.mtime + 1 };
        return old;
      });
      throw new Error('Host rejected the write');
    });
    expect(await h.writes.update(h.proof(), { statusId: 'active' })).toMatchObject({
      outcome: 'failed',
      effects: 'unknown',
    });
    expect(h.reads.get(path)).toMatchObject({ type: 'error', reason: 'incomplete' });
  } finally {
    h.dispose();
  }
});
it('preserves a real false and validates the combined dates after both assignments', async () => {
  const h = await harness({ [path]: '---\nstart: 2026-01-01\nend: 2026-02-01\n---\n#project' });
  try {
    h.projects.propertyDefinitions['property:Flag'] = { type: 'checkbox' };
    const result = await h.writes.update(h.proof(), {
      fields: [
        { fieldId: 'start', value: '2026-03-01' },
        { fieldId: 'end', value: '2026-04-01' },
        { fieldId: 'property:flag', value: false },
      ],
    });
    expect(result).toMatchObject({ effects: 'committed' });
    expect(await h.read(path)).toContain('Flag: false');
  } finally {
    h.dispose();
  }
});
it.each(['before', 'after', 'replaced'])(
  'accounts for a lost update acknowledgement %s storage',
  async (when) => {
    const h = await harness();
    try {
      const vault = h.app.vault,
        process = vault.process.bind(vault);
      vi.spyOn(vault, 'process').mockImplementationOnce(async (file, transform) => {
        if (when === 'before') transform(await vault.read(file));
        else await process(file, transform);
        if (when === 'replaced') {
          await vault.rename(file, 'old.md');
          await vault.create(path, original);
        }
        throw new Error('host failure');
      });
      expect(await h.writes.update(h.proof(), { statusId: 'active' })).toMatchObject({
        outcome: 'failed',
        effects: { before: 'unchanged', after: 'committed', replaced: 'unknown' }[when],
      });
    } finally {
      h.dispose();
    }
  },
);
it('omits the reference when a host replaces the created note with identical bytes', async () => {
  const h = await harness();
  try {
    h.projects.createFolder = '';
    h.projects.taskInsertionSection = '#project';
    const vault = h.app.vault,
      create = vault.create.bind(vault);
    vi.spyOn(vault, 'create').mockImplementationOnce(async (dest, content) => {
      const file = await create(dest, content);
      await vault.rename(file, 'moved.md');
      await create(dest, content);
      return file;
    });
    const result = await h.writes.create({ name: 'New' });
    expect(result).toEqual({ outcome: 'failed', effects: 'committed', reason: 'unavailable' });
  } finally {
    h.dispose();
  }
});
it('treats a created path without a returned file as an unknown acknowledgement', async () => {
  const h = await harness();
  try {
    h.projects.createFolder = '';
    h.projects.taskInsertionSection = '#project';
    const vault = h.app.vault,
      create = vault.create.bind(vault);
    vi.spyOn(vault, 'create').mockImplementationOnce(async (dest, content) => {
      await create(dest, content);
      throw new Error('lost');
    });
    expect(await h.writes.create({ name: 'New' })).toEqual({
      outcome: 'failed',
      effects: 'unknown',
      reason: 'io',
    });
  } finally {
    h.dispose();
  }
});
it('retains the owned note when Templater suppression cleanup fails without rendering', async () => {
  const h = await harness();
  try {
    h.projects.taskInsertionSection = '#project';
    const starts: string[] = [];
    Object.defineProperty(h.app, 'plugins', {
      configurable: true,
      value: {
        getPlugin: () => ({
          templater: {
            files_with_pending_templates: new Set<string>(),
            start_templater_task: (dest: string) => starts.push(dest),
            end_templater_task: () => Promise.reject(new Error('cleanup')),
            create_running_config: () => {
              throw new Error('unexpected render');
            },
            read_and_parse_template: () => {
              throw new Error('unexpected render');
            },
          },
        }),
      },
    });
    expect(await h.writes.create({ name: 'Safe' })).toMatchObject({
      outcome: 'failed',
      effects: 'committed',
      project: { path: 'Projects/Safe.md' },
    });
    expect(starts).toEqual(['Projects/Safe.md']);
    expect(await h.read('Projects/Safe.md')).toContain('#project');
  } finally {
    h.dispose();
  }
});

it('does not infer an unchanged workspace from an absent path after a lost creation acknowledgement', async () => {
  const h = await harness();
  try {
    h.projects.createFolder = '';
    h.projects.taskInsertionSection = '#project';
    const vault = h.app.vault,
      create = vault.create.bind(vault);
    vi.spyOn(vault, 'create').mockImplementationOnce(async (dest, content) => {
      const owned = await create(dest, content);
      await vault.rename(owned, 'Moved.md');
      throw new Error('no ack');
    });
    expect(await h.writes.create({ name: 'New' })).toEqual({
      outcome: 'failed',
      effects: 'unknown',
      reason: 'io',
    });
    expect(await h.read('Moved.md')).toContain('#project');
  } finally {
    h.dispose();
  }
});
it('omits a replaced project after a no-op transform', async () => {
  const h = await harness();
  try {
    const vault = h.app.vault,
      process = vault.process.bind(vault);
    vi.spyOn(vault, 'process').mockImplementationOnce(async (file, transform) => {
      const content = await process(file, transform);
      await vault.rename(file, 'Moved.md');
      await vault.create(path, original);
      return content;
    });
    expect(await h.writes.update(h.proof(), { fields: [{ ...budget, value: null }] })).toEqual({
      outcome: 'noop',
      effects: 'unchanged',
    });
  } finally {
    h.dispose();
  }
});

it.each(['scope', 'default'])(
  'rejects a changed %s after folder setup even when the original candidate is permitted',
  async (race) => {
    const h = await harness();
    try {
      h.projects.taskInsertionSection = '#project';
      h.projects.defaultStatusId = '';
      const vault = h.app.vault,
        make = vault.createFolder.bind(vault);
      vi.spyOn(vault, 'createFolder').mockImplementationOnce(async (path) => {
        const result = await make(path);
        if (race === 'scope') await h.index.refreshSourceExclusion(() => false);
        else Object.assign(h.projects, { defaultStatusId: 'missing' });
        return result;
      });
      expect(await h.writes.create({ name: 'New' })).toMatchObject({
        outcome: 'failed',
        effects: 'partial',
      });
      expect(vault.getFileByPath('Projects/New.md')).toBeNull();
    } finally {
      h.dispose();
    }
  },
);
it('declines public creation before provisioning when an active Templater cannot suppress its automatic hook', async () => {
  const h = await harness();
  try {
    h.projects.taskInsertionSection = '#project';
    Object.defineProperty(h.app, 'plugins', {
      configurable: true,
      value: { getPlugin: () => ({ templater: {} }) },
    });
    expect(await h.writes.create({ name: 'New' })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
      reason: 'unsupported',
    });
    expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
  } finally {
    h.dispose();
  }
});

it('does not reinstall a superseded readback over a newer private source', async () => {
  const h = await harness();
  try {
    const vault = h.app.vault,
      process = vault.process.bind(vault),
      read = vault.read.bind(vault);
    vi.spyOn(vault, 'process').mockImplementationOnce(async (file, transform) => {
      const content = await process(file, transform);
      vi.spyOn(vault, 'read').mockImplementationOnce(async (target) => {
        const old = await read(target);
        await h.external(path, '#private #project');
        return old;
      });
      return content;
    });
    const result = await h.writes.update(h.proof(), { statusId: 'active' });
    expect(result).toEqual({ outcome: 'changed', effects: 'committed' });
    expect(h.reads.get(path)).toMatchObject({ type: 'ok', value: undefined });
  } finally {
    h.dispose();
  }
});

const scalarHeader = '---\nexample: |\n  ---\n';
const sentinel = 'secret: do-not-copy\n---\n#project';
it('excludes private metadata after an indented YAML separator from reading and template creation', async () => {
  const content = `${scalarHeader}tags: [private]\n${sentinel}`;
  const h = await harness({ [path]: content });
  try {
    expect(h.reads.summary(path)).toMatchObject({ type: 'ok', value: undefined });
    h.projects.templatePath = path;
    expect(await h.writes.create({ name: 'New', statusId: null })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
    });
    expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
  } finally {
    h.dispose();
  }
});
it('checks staged private metadata after an indented YAML separator', async () => {
  const h = await harness({ [path]: `${scalarHeader}tags: [visible]\n${sentinel}` });
  try {
    const live = await h.read(path);
    expect(h.reads.guard(h.proof(), live, live.replace('[visible]', '[private]'))).toMatchObject({
      type: 'error',
    });
    expect(
      h.reads.prospective('Projects/New.md', live.replace('[visible]', '[private]')),
    ).toMatchObject({ type: 'error' });
  } finally {
    h.dispose();
  }
});
it('rejects overwriting an unsupported numeric value in BOM-prefixed frontmatter', async () => {
  const content = '\uFEFF---\r\nBudget: wrong\r\nkeep: unrelated\r\n---\r\n#project\r\n';
  const h = await harness({ [path]: content });
  try {
    expect(await h.writes.update(h.proof(), { fields: [budget] })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
    });
    expect(await h.read(path)).toBe(content);
  } finally {
    h.dispose();
  }
});
it.each(['existing header', 'new header'])(
  'keeps a single leading BOM, CRLF and body bytes when writing a %s',
  async (kind) => {
    const body = '#project\r\nbody without terminal newline';
    const header = kind === 'existing header' ? '---\r\nkeep: unrelated\r\n---\r\n' : '';
    const h = await harness({ [path]: `\uFEFF${header}${body}` });
    try {
      expect(await h.writes.update(h.proof(), { fields: [budget] })).toMatchObject({
        outcome: 'changed',
        effects: 'committed',
      });
      expect(await h.read(path)).toBe(
        `\uFEFF---\r\n${header === '' ? '' : 'keep: unrelated\r\n'}Budget: 0\r\n---\r\n${body}`,
      );
    } finally {
      h.dispose();
    }
  },
);
it.each(['  ---\ntags: [private]\n---\n', '---\nexample: |\n  ---\ntags: [private]\n'])(
  'fails closed on ambiguous or unterminated frontmatter before template consumption',
  async (header) => {
    const h = await harness({ [path]: `${header}#project` });
    try {
      expect(h.reads.get(path)).toMatchObject({ type: 'error', reason: 'incomplete' });
      h.projects.templatePath = path;
      expect(await h.writes.create({ name: 'New', statusId: null })).toMatchObject({
        outcome: 'failed',
        effects: 'unchanged',
      });
      expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
    } finally {
      h.dispose();
    }
  },
);

it.each(['  ---', '---  '])(
  'retains ordinary source exclusion for the legacy opening %j while public project reads fail closed',
  async (opening) => {
    const h = await harness({ [path]: `${opening}\ntags: [private]\n---\n#project\n- [ ] secret` });
    try {
      expect(await h.client().tasks.list({ path })).toMatchObject({
        ok: true,
        value: { items: [] },
      });
      expect(h.reads.get(path)).toMatchObject({ type: 'error', reason: 'incomplete' });
    } finally {
      h.dispose();
    }
  },
);

it.each(['~', 'null', '...\ntags: [private]'])(
  'rejects an unsupported or discordant YAML document %j before using its body',
  async (yaml) => {
    const h = await harness({ [path]: `---\n${yaml}\n---\n#project` });
    try {
      expect(h.reads.summary(path)).toMatchObject({ type: 'error', reason: 'incomplete' });
      expect(h.reads.prospective('New.md', `---\n${yaml}\n---\n#project`)).toMatchObject({
        type: 'error',
        reason: 'incomplete',
      });
    } finally {
      h.dispose();
    }
  },
);

it('preserves task exclusion for an unverified legacy closer without authorizing a project', async () => {
  const h = await harness({ [path]: '---\ntags: [private]\n  ---\n#project\n- [ ] secret' });
  try {
    expect(await h.client().tasks.list({ path })).toMatchObject({ ok: true, value: { items: [] } });
    expect(h.reads.summary(path)).toMatchObject({ type: 'error', reason: 'incomplete' });
  } finally {
    h.dispose();
  }
});

it('keeps the second duplicate root and pending child plan after frontmatter insertion', async () => {
  const body = '#project\n- [ ] Same\n  - [ ] Child\n- [ ] Same\n  - [ ] Child\n';
  const h = await harness({ [path]: body });
  try {
    const api = h.client();
    const listed = await api.tasks.list();
    if (!listed.ok) throw new Error(listed.error.code);
    const second = expectDefined(
      listed.value.items.filter((item) => item.parentTarget === undefined)[1],
    );
    const tree = await expectDefined(api.tasks.tree)({ target: second.target });
    if (!tree.ok) throw new Error(tree.error.code);
    const child = expectDefined(tree.value.tree.children[0]);
    const plan = await expectDefined(api.tasks.prepare)({
      kind: 'edit',
      target: second.target,
      expectedRevision: second.revision,
      operation: {
        type: 'patch',
        target: child.target,
        patch: { markdownTitle: { type: 'set', value: 'Only second' } },
      },
    });
    if (!plan.ok) throw new Error(plan.error.code);
    expect(
      await h.writes.update(h.proof(), { fields: [{ fieldId: 'start', value: '2026-11-08' }] }),
    ).toMatchObject({ effects: 'committed' });
    expect(await api.tasks.get(second.target)).toMatchObject({ ok: true });
    const refreshed = await expectDefined(api.tasks.prepare)({
      kind: 'refresh',
      plan: plan.value.target,
      expectedPlanRevision: plan.value.revision,
    });
    if (!refreshed.ok) throw new Error(refreshed.error.code);
    const receipt = await expectDefined(api.tasks.apply)({
      plan: refreshed.value.target,
      expectedPlanRevision: refreshed.value.revision,
      requestId: 'project-child',
      expiresAt: Date.UTC(2026, 7, 1, 12, 1),
    });
    expect(receipt).toMatchObject({ ok: true, receipt: { effects: 'committed' } });
    expect(await h.read(path)).toContain(
      '- [ ] Same\n  - [ ] Child\n- [ ] Same\n  - [ ] Only second',
    );
  } finally {
    h.dispose();
  }
});

it('uses a configured Markdown template outside task scope only for the command client', async () => {
  const h = await harness({ 'Ignored/Project.md': '#project\n# {{title}}\n- [ ] Seed\n' });
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    expect(await h.writes.create({ name: 'Public' })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
    });
    expect(
      await h.writes.create({ name: 'Command', fields: [budget] }, 'configured-templater'),
    ).toMatchObject({
      outcome: 'changed',
      effects: 'committed',
      project: { path: 'Projects/Command.md' },
    });
    expect(await h.read('Projects/Command.md')).toBe(
      '---\nstatus: Active\nBudget: 0\n---\n#project\n# Command\n- [ ] Seed\n',
    );
  } finally {
    h.dispose();
  }
});

it('confirms an owned project when a metadata event supersedes the final read of the same bytes', async () => {
  const h = await harness({ 'Ignored/Project.md': '#project\n- [ ] Seed\n' });
  const target = 'Projects/New.md';
  const content = '---\nstatus: Active\n---\n#project\n- [ ] Seed\n';
  const pending = deferred<string>();
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    const vault = h.app.vault;
    const cachedRead = vault.cachedRead.bind(vault);
    vi.spyOn(vault, 'cachedRead').mockImplementation((file) =>
      file.path === target ? pending.promise : cachedRead(file),
    );
    const read = vault.read.bind(vault);
    let notified = false;
    let metadataWaiting = false;
    vi.spyOn(vault, 'read').mockImplementation(async (file) => {
      if (file.path === target) {
        if (!notified) {
          notified = true;
          metadataChangedEmitter(h.app)(file, content, {});
        } else if (!metadataWaiting) {
          metadataWaiting = true;
          return pending.promise;
        }
      }
      return read(file);
    });

    expect(await h.writes.create({ name: 'New' }, 'configured-templater')).toMatchObject({
      outcome: 'changed',
      project: { path: target, stats: { total: 1 } },
    });
    expect(await h.read(target)).toBe(content);
  } finally {
    pending.resolve(content);
    await flushMicrotasks();
    h.dispose();
  }
});

it('withholds the project reference when its status binding changes during final readback', async () => {
  const h = await harness();
  try {
    const read = h.app.vault.read.bind(h.app.vault);
    vi.spyOn(h.app.vault, 'read').mockImplementation(async (file) => {
      if (file.path === 'Projects/New.md') h.projects.statusProperty = 'stage';
      return read(file);
    });
    expect(await h.writes.create({ name: 'New' }, 'configured-templater')).toMatchObject({
      outcome: 'failed',
      effects: 'committed',
    });
    expect(await h.read('Projects/New.md')).toContain('status: Active');
  } finally {
    h.dispose();
  }
});

it('runs a configured executable template once and reads the finished note before confirming its project', async () => {
  const h = await harness({ 'Ignored/Project.md': '<% executable %>' });
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    h.projects.membershipQuery = 'Projects/ AND (#project OR #client)';
    const renderer = installTemplater(h.app, async (file) => `#project\n# ${file.basename}\n`);
    renderer.finish.mockImplementation(async () => {
      const file = expectDefined(h.app.vault.getFileByPath('Projects/Command.md') ?? undefined);
      await h.app.vault.process(file, (live) => `${live}- [ ] From hook\n`);
    });
    expect(
      await h.writes.create({ name: 'Command', fields: [budget] }, 'configured-templater'),
    ).toMatchObject({
      outcome: 'changed',
      project: { path: 'Projects/Command.md', stats: { total: 1 } },
    });
    expect(await h.read('Projects/Command.md')).toContain(
      'Budget: 0\n---\n#project\n# Command\n- [ ] From hook\n',
    );
    expect(renderer.parse).toHaveBeenCalledTimes(1);
  } finally {
    h.dispose();
  }
});

it.each([
  ['render', ''],
  ['edited destination', 'other writer'],
  ['replaced destination', 'replacement'],
  ['nonmember', ''],
  ['excluded content', ''],
])('records partial creation and preserves the live file after %s', async (race, live) => {
  const h = await harness({ 'Ignored/Project.md': '<% script %>' });
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    installTemplater(h.app, async (file) => {
      if (race === 'render') throw new Error('Failed to run');
      if (race === 'edited destination') await h.app.vault.modify(file, 'other writer');
      if (race === 'replaced destination') {
        await h.app.vault.rename(file, 'moved.md');
        await h.app.vault.create('Projects/New.md', 'replacement');
      }
      if (race === 'nonmember') return 'body';
      return race === 'excluded content' ? '#private #project' : '#project';
    });
    expect(await h.writes.create({ name: 'New' }, 'configured-templater')).toMatchObject({
      outcome: 'failed',
      effects: 'partial',
      ...(race === 'nonmember' ? { reason: 'membership' } : {}),
    });
    expect(await h.read('Projects/New.md')).toBe(live);
  } finally {
    h.dispose();
  }
});

it.each([
  ['excluded destination', 'Ignored/Exec.md', 'destination-excluded'],
  ['nonmember', 'Ignored/Static.md', 'membership'],
  ['missing template', 'missing.md', 'template-missing'],
  ['unavailable Templater', 'Ignored/Exec.md', 'template-unavailable'],
])('reports %s before provisioning a project folder', async (kind, templatePath, reason) => {
  const h = await harness({ 'Ignored/Static.md': 'body', 'Ignored/Exec.md': '<% dynamic %>' });
  try {
    h.projects.templatePath = templatePath;
    if (kind === 'excluded destination') {
      h.projects.createFolder = 'Ignored/New';
      installTemplater(h.app);
    }
    expect(await h.writes.create({ name: 'New' }, 'configured-templater')).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
      reason,
    });
    expect(h.app.vault.getAbstractFileByPath(h.projects.createFolder)).toBeNull();
  } finally {
    h.dispose();
  }
});

it.each([
  ['a folder outside the membership query', 'ClientProjects/ AND #project'],
  ['an empty membership query', '   '],
  ['invalid membership syntax', '#project AND ('],
])('does not start Templater for %s', async (_scenario, query) => {
  const h = await harness({ 'Ignored/Project.md': '<% script %>' });
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    h.projects.membershipQuery = query;
    const renderer = installTemplater(h.app, async () => '#project');
    expect(await h.writes.create({ name: 'New' }, 'configured-templater')).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
      reason: 'membership',
    });
    expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
    expect(renderer.parse).not.toHaveBeenCalled();
  } finally {
    h.dispose();
  }
});

it('validates the requested status before running an executable project template', async () => {
  const h = await harness({ 'Ignored/Project.md': '<% script %>' });
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    installTemplater(h.app);
    expect(
      await h.writes.create({ name: 'New', statusId: 'missing' }, 'configured-templater'),
    ).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
      reason: 'invalid',
    });
    expect(h.app.vault.getAbstractFileByPath('Projects')).toBeNull();
  } finally {
    h.dispose();
  }
});

it('seeds tag membership on template-free command creation and leaves public creation explicit', async () => {
  const h = await harness();
  try {
    h.projects.membershipQuery = '#team/project';
    expect(await h.writes.create({ name: 'Public' })).toMatchObject({
      outcome: 'failed',
      effects: 'unchanged',
      reason: 'membership',
    });
    expect(await h.writes.create({ name: 'Command' }, 'configured-templater')).toMatchObject({
      outcome: 'changed',
      project: { path: 'Projects/Command.md' },
    });
    expect(h.reads.get('Projects/Command.md')).toMatchObject({
      type: 'ok',
      value: { tags: ['#team/project'], status: { id: 'active' } },
    });
  } finally {
    h.dispose();
  }
});

it.each(['template replacement', 'scope change', 'setting change'])(
  'stops before writing rendered bytes after a %s during Templater execution',
  async (race) => {
    const template = 'Ignored/Project.md';
    const h = await harness({ [template]: '<% script %>' });
    try {
      h.projects.templatePath = template;
      installTemplater(h.app, async () => {
        if (race === 'setting change') h.projects.createFolder = 'Elsewhere';
        if (race === 'scope change') await h.index.refreshSourceExclusion(() => false);
        if (race === 'template replacement') {
          const file = expectDefined(h.app.vault.getFileByPath(template) ?? undefined);
          await h.app.vault.rename(file, 'Old.md');
          await h.app.vault.create(template, '<% script %>');
        }
        return '#project\nRendered';
      });
      expect(await h.writes.create({ name: 'Project' }, 'configured-templater')).toMatchObject({
        outcome: 'failed',
        effects: 'partial',
      });
      expect(await h.read('Projects/Project.md')).toBe('');
    } finally {
      h.dispose();
    }
  },
);

it('preserves post-hook metadata when it contradicts the reviewed assignment and withholds project success', async () => {
  const h = await harness({ 'Ignored/Project.md': '<% dynamic %>' });
  try {
    h.projects.templatePath = 'Ignored/Project.md';
    const renderer = installTemplater(h.app, async () => '#project\n');
    renderer.finish.mockImplementation(async () => {
      const file = expectDefined(h.app.vault.getFileByPath('Projects/New.md') ?? undefined);
      await h.app.vault.process(file, (live) => live.replace('Budget: 0', 'Budget: 9'));
    });
    expect(
      await h.writes.create({ name: 'New', fields: [budget] }, 'configured-templater'),
    ).toMatchObject({
      outcome: 'failed',
      effects: 'partial',
    });
    expect(await h.read('Projects/New.md')).toContain('Budget: 9');
  } finally {
    h.dispose();
  }
});
