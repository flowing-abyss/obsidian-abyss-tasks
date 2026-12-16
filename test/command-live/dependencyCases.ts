import type { EvalCase } from './corpus';
import { files } from './fixtures';

const launch = 'projects/Launch.md';
const launchNotes = files('# Inbox\n', {
  [launch]:
    '# Launch\n- [ ] Draft 🆔 draft\n- [ ] Review 🆔 review\n- [ ] Publish 🆔 publish ⛔ draft, legal\n- [ ] Legal 🆔 legal\n- [ ] Translate #keep ⛔ draft\n',
  'projects/Archive.md': '# Archive\n- [ ] Review #keep 🆔 archive\n- [ ] Publish ⛔ archive\n',
});
const reverseNotes = files(
  '- [ ] Макет 🆔 art\n- [ ] Текст 🆔 copy ⛔ art, budget\n- [ ] Бюджет 🆔 budget\n- [ ] Проверка ⛔ copy, art\n',
);

const selectedNotes = files(
  '- [ ] Купить запчасти к велосипеду #task/inbox\n- [ ] Заказать цепь #task/inbox 🆔 chain\n',
  { 'archive.md': '- [ ] Заказать цепь #old\n' },
);
export const dependencyCases: readonly EvalCase[] = [
  {
    id: 'dependency-selection',
    family: 'dependencies',
    split: 'development',
    profile: 'owner',
    selection: { path: 'a.md', lines: [0, 1] },
    files: selectedNotes,
    turns: [
      {
        text: 'Свяжи выбранные задачи зависимостью. Сначала уточни у меня, какую выполнить первой.',
        expect: {
          status: 'question',
          proposalKinds: [],
          files: selectedNotes,
          writeCount: 0,
          focus: [
            { kind: 'task', path: 'a.md', line: 0 },
            { kind: 'task', path: 'a.md', line: 1 },
          ],
        },
      },
      {
        text: 'заказ цепи',
        expect: {
          status: 'ready',
          files: selectedNotes,
          proposalKinds: ['dependencies'],
          writeCount: 0,
          dependencyPlans: [{ action: 'add', blocker: 'a.md:1', dependent: 'a.md:0' }],
        },
      },
      {
        text: 'Сохрани связь.',
        expect: {
          status: 'saved',
          proposalKinds: [],
          writeCount: 1,
          createdFiles: [],
          files: {
            ...selectedNotes,
            'a.md':
              '- [ ] Купить запчасти к велосипеду #task/inbox ⛔ chain\n- [ ] Заказать цепь #task/inbox 🆔 chain\n',
          },
        },
      },
    ],
  },
  {
    id: 'dependency-insert',
    family: 'dependencies',
    split: 'development',
    profile: 'project',
    files: launchNotes,
    turns: [
      {
        text: 'Check the current dependencies in projects/Launch.md. Insert the existing Review task between Draft and Publish. Replace the direct Draft → Publish dependency with Draft → Review → Publish. Keep the other prerequisites and all other tasks as they are. Show the preview before saving.',
        expect: {
          status: 'ready',
          files: launchNotes,
          proposalKinds: ['dependencies'],
          writeCount: 0,
          dependencyPlans: [
            { action: 'remove', blocker: `${launch}:1`, dependent: `${launch}:3` },
            { action: 'add', blocker: `${launch}:1`, dependent: `${launch}:2` },
            { action: 'add', blocker: `${launch}:2`, dependent: `${launch}:3` },
          ],
        },
      },
      {
        text: 'Save this dependency change.',
        expect: {
          status: 'saved',
          proposalKinds: [],
          writeCount: 1,
          createdFiles: [],
          files: {
            ...launchNotes,
            [launch]:
              '# Launch\n- [ ] Draft 🆔 draft\n- [ ] Review 🆔 review ⛔ draft\n- [ ] Publish 🆔 publish ⛔ legal, review\n- [ ] Legal 🆔 legal\n- [ ] Translate #keep ⛔ draft\n',
          },
        },
      },
    ],
  },
  {
    id: 'dependency-reverse',
    family: 'dependencies',
    split: 'held-out',
    files: reverseNotes,
    turns: [
      {
        text: 'Посмотри зависимости задачи «Текст» в a.md. Разверни только связь с задачей «Макет». Теперь «Макет» должен ждать «Текст». Остальные зависимости оставь как есть. Покажи изменения до сохранения.',
        expect: {
          status: 'ready',
          files: reverseNotes,
          proposalKinds: ['dependencies'],
          writeCount: 0,
          dependencyPlans: [
            { action: 'remove', blocker: 'a.md:0', dependent: 'a.md:1' },
            { action: 'add', blocker: 'a.md:1', dependent: 'a.md:0' },
          ],
        },
      },
      {
        text: 'Сохрани эти изменения.',
        expect: {
          status: 'saved',
          proposalKinds: [],
          writeCount: 1,
          createdFiles: [],
          files: {
            ...reverseNotes,
            'a.md':
              '- [ ] Макет 🆔 art ⛔ copy\n- [ ] Текст 🆔 copy ⛔ budget\n- [ ] Бюджет 🆔 budget\n- [ ] Проверка ⛔ copy, art\n',
          },
        },
      },
    ],
  },
];
