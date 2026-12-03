import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectCreationComposer } from '../src/panels/projects/ProjectCreationComposer';
import { ProjectCreationError } from '../src/projects/projectCreation';
import { dispatchImeKey, expectDefined, flushMicrotasks, freshContainer } from './helpers';

afterEach(() => {
  activeDocument.body.empty();
  vi.restoreAllMocks();
});

function harness(create = vi.fn().mockResolvedValue('Projects/New.md')) {
  const host = freshContainer();
  activeDocument.body.append(host);
  const anchor = host.createEl('button', { text: 'New project' });
  const created = vi.fn();
  const failed = vi.fn();
  const openProject = vi.fn();
  const composer = new ProjectCreationComposer({
    host,
    boundary: host,
    statuses: () => [
      { id: 'done', label: 'Done' },
      { id: 'planned', label: 'Planned' },
    ],
    create,
    created,
    failed,
    openProject,
  });
  return { host, anchor, composer, create, created, failed, openProject };
}

function submit(host: HTMLElement, name: string): void {
  const input = expectDefined(host.querySelector<HTMLInputElement>('.abyss-project-creation-name'));
  input.value = name;
  expectDefined(host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit')).click();
}

describe('ProjectCreationComposer', () => {
  it('submits the chosen preset using its stable id', async () => {
    const h = harness();
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    const picker = expectDefined(
      h.host.querySelector<HTMLSelectElement>('select[aria-label="Project status"]'),
    );
    expect(picker.selectedOptions[0]?.textContent).toBe('Done');
    picker.value = 'planned';
    picker.dispatchEvent(new Event('change'));
    submit(h.host, 'New');
    expect(picker.disabled).toBe(true);
    await flushMicrotasks();
    expect(h.create).toHaveBeenCalledWith({ name: 'New', statusId: 'planned' });
    expect(h.created).toHaveBeenCalledWith('Projects/New.md', 'planned');
  });

  it('retains the chosen status with its name draft when reopened from the same context', () => {
    const h = harness();
    const context = { anchor: h.anchor, statusId: 'done', statusLabel: 'Done' };
    h.composer.open(context);
    const picker = expectDefined(h.host.querySelector<HTMLSelectElement>('select'));
    picker.value = 'planned';
    picker.dispatchEvent(new Event('change'));
    expectDefined(h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name')).value =
      'Draft';
    expectDefined(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-cancel'),
    ).click();
    h.composer.open(context);
    expect(h.host.querySelector('select')?.value).toBe('planned');
    expect(h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name')?.value).toBe(
      'Draft',
    );
  });

  it('captures contextual status and blocks duplicate submissions while pending', async () => {
    let resolve: ((path: string) => void) | undefined;
    const create = vi.fn(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const h = harness(create);
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    submit(h.host, 'New');
    expectDefined(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit'),
    ).click();

    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({ name: 'New', statusId: 'done' });
    resolve?.('Projects/New.md');
    await flushMicrotasks();
    expect(h.created).toHaveBeenCalledWith('Projects/New.md', 'done');
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    expect(
      expectDefined(h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name')).value,
    ).toBe('');
  });

  it('retains the draft and retries only status on an owned partial failure', async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(
        new ProjectCreationError('status failed', {
          createdPath: 'Projects/New.md',
          phase: 'status',
          statusId: 'done',
          cause: new Error('disk full'),
        }),
      )
      .mockResolvedValueOnce('Projects/New.md');
    const h = harness(create);
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    submit(h.host, 'New');
    await flushMicrotasks();

    expect(
      expectDefined(h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name')).value,
    ).toBe('New');
    expect(
      expectDefined(h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit'))
        .textContent,
    ).toBe('Retry status');
    submit(h.host, 'New');
    await flushMicrotasks();

    expect(create).toHaveBeenNthCalledWith(2, {
      name: 'New',
      statusId: 'done',
      recoveryPath: 'Projects/New.md',
    });
  });

  it('keeps the attempted path visible and prevents retry after an unacknowledged create', async () => {
    const error = new ProjectCreationError('Unconfirmed', {
      createdPath: 'Projects/New.md',
      phase: 'verification',
      cause: new Error('Host failure'),
    });
    const h = harness(vi.fn().mockRejectedValue(error));
    h.composer.open({ anchor: h.anchor });
    submit(h.host, 'New');
    await flushMicrotasks();
    expect(h.host.querySelector('.abyss-project-creation-error')?.textContent).toContain(
      'Check Projects/New.md before creating another project.',
    );
    expect(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit')?.disabled,
    ).toBe(true);
  });

  it('offers the owned note instead of allowing a duplicate after template failure', async () => {
    const create = vi.fn().mockRejectedValue(
      new ProjectCreationError('template failed', {
        createdPath: 'Projects/New.md',
        phase: 'template',
        cause: new Error('Templater failed'),
      }),
    );
    const h = harness(create);
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    submit(h.host, 'New');
    await flushMicrotasks();

    const anchor = h.anchor;
    expect(
      expectDefined(h.host.querySelector<HTMLSelectElement>('.abyss-project-creation-status'))
        .value,
    ).toBe('done');

    expect(
      expectDefined(h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit'))
        .disabled,
    ).toBe(true);
    expectDefined(h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-open')).click();
    expect(h.openProject).toHaveBeenCalledWith('Projects/New.md');

    expectDefined(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-cancel'),
    ).click();
    h.composer.open({ anchor: h.anchor, statusId: 'planned', statusLabel: 'Planned' });
    const input = expectDefined(
      h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    );
    expect(
      expectDefined(h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit'))
        .disabled,
    ).toBe(true);
    expectDefined(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-another'),
    ).click();
    expect(
      expectDefined(h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-submit'))
        .disabled,
    ).toBe(false);
    expect(
      expectDefined(h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name')).value,
    ).toBe('');
    expect(h.host.querySelector('.abyss-project-creation-name')).toBe(input);
    expect(h.anchor).toBe(anchor);
    expect(
      expectDefined(h.host.querySelector<HTMLSelectElement>('.abyss-project-creation-status'))
        .value,
    ).toBe('planned');
    submit(h.host, 'Different');
    await flushMicrotasks();
    expect(create).toHaveBeenLastCalledWith({ name: 'Different', statusId: 'planned' });
  });

  it('keeps the error line hidden when a create fails without a message', async () => {
    const h = harness(vi.fn().mockRejectedValue(undefined));
    h.composer.open({ anchor: h.anchor });
    submit(h.host, 'New');
    await flushMicrotasks();

    const error = expectDefined(h.host.querySelector<HTMLElement>('.abyss-project-creation-error'));
    // Storing the empty cause as the error text would show a blank or "undefined" error line.
    expect(error.hidden).toBe(true);
    expect(error.textContent).toBe('');
    expect(h.failed).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('removes a retained recovery status label for a fresh draft without status context', async () => {
    const create = vi.fn().mockRejectedValue(
      new ProjectCreationError('template failed', {
        createdPath: 'Projects/New.md',
        phase: 'template',
        cause: new Error('Templater failed'),
      }),
    );
    const h = harness(create);
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    submit(h.host, 'New');
    await flushMicrotasks();
    expect(h.host.querySelector<HTMLSelectElement>('.abyss-project-creation-status')?.value).toBe(
      'done',
    );

    expectDefined(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-cancel'),
    ).click();
    h.composer.open({ anchor: h.anchor });
    const input = expectDefined(
      h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    );
    expectDefined(
      h.host.querySelector<HTMLButtonElement>('.abyss-project-creation-another'),
    ).click();

    expect(h.host.querySelector('.abyss-project-creation-status')).toBeNull();
    expect(h.host.querySelector('.abyss-project-creation-name')).toBe(input);
  });

  it('closes on Escape and restores the trigger without cancelling pending ownership', async () => {
    let resolve: ((path: string) => void) | undefined;
    const h = harness(
      vi.fn(
        () =>
          new Promise<string>((done) => {
            resolve = done;
          }),
      ),
    );
    h.composer.open({ anchor: h.anchor, statusId: 'active', statusLabel: 'Active' });
    submit(h.host, 'New');
    expectDefined(
      h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
    ).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(h.host.querySelector('.abyss-project-creation-composer')).toBeNull();
    expect(h.anchor).toBe(activeDocument.activeElement);
    resolve?.('Projects/New.md');
    await flushMicrotasks();
    expect(h.created).toHaveBeenCalledWith('Projects/New.md', 'active');
  });

  it('owns document Escape after focus falls back without reclaiming deliberate external focus', async () => {
    const create = vi.fn().mockRejectedValue(
      new ProjectCreationError('template failed', {
        createdPath: 'Projects/New.md',
        phase: 'template',
        cause: new Error('Templater failed'),
      }),
    );
    const h = harness(create);
    h.composer.open({ anchor: h.anchor, statusId: 'done', statusLabel: 'Done' });
    submit(h.host, 'New');
    await flushMicrotasks();
    expectDefined(h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name')).blur();
    expect(activeDocument.activeElement).toBe(activeDocument.body);

    activeDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(h.host.querySelector('.abyss-project-creation-composer')).toBeNull();
    expect(activeDocument.activeElement).toBe(h.anchor);

    h.composer.open({ anchor: h.anchor, statusId: 'planned', statusLabel: 'Planned' });
    const external = activeDocument.body.createEl('button', { text: 'Outside composer' });
    external.focus();
    activeDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(h.host.querySelector('.abyss-project-creation-composer')).toBeNull();
    expect(activeDocument.activeElement).toBe(external);
  });

  it('clamps a preferred-width composer inside a narrow overview without moving layout children', () => {
    const h = harness();
    Object.defineProperties(h.host, {
      clientWidth: { configurable: true, value: 240 },
      clientHeight: { configurable: true, value: 180 },
    });
    const childCount = h.host.childElementCount;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === h.host) return new DOMRect(100, 100, 240, 180);
      if (this === h.anchor) return new DOMRect(310, 140, 24, 24);
      if (this.classList.contains('abyss-project-creation-composer')) {
        return new DOMRect(0, 0, Number.parseFloat(this.style.width), 100);
      }
      return new DOMRect();
    });

    h.composer.open({ anchor: h.anchor });
    const composer = expectDefined(
      h.host.querySelector<HTMLElement>('.abyss-project-creation-composer'),
    );

    expect(composer.style.width).toBe('224px');
    expect(composer.style.left).toBe('8px');
    expect(h.host.childElementCount).toBe(childCount + 1);
    expect(h.anchor.parentElement).toBe(h.host);
  });

  it.each(['composing', 'legacy'] as const)(
    'leaves IME-owned Enter and Escape in the name field to the IME (%s)',
    async (ime) => {
      const h = harness();
      h.composer.open({ anchor: h.anchor });
      const input = expectDefined(
        h.host.querySelector<HTMLInputElement>('.abyss-project-creation-name'),
      );
      input.value = 'かな';
      const keys = ['Enter', 'Escape'].map((key) => dispatchImeKey(input, key, ime));
      await flushMicrotasks();

      // A guard on the surface Enter alone still lets the document Escape capture close it.
      expect(keys.map((event) => event.defaultPrevented)).toEqual([false, false]);
      expect(h.create).not.toHaveBeenCalled();
      expect(h.host.querySelector('.abyss-project-creation-composer')).not.toBeNull();
    },
  );
});
