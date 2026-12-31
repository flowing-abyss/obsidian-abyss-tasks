import json from '@eslint/json';
import prettier from 'eslint-config-prettier';
import obsidianmd from 'eslint-plugin-obsidianmd';
import regexp from 'eslint-plugin-regexp';
import sonarjs from 'eslint-plugin-sonarjs';
import { defineConfig, globalIgnores } from 'eslint/config';
import * as globals from 'globals';
import { projectAmbientRule } from './eslint-project-policy.mts';

const testFiles = [
  'test/**/*.ts',
  'vitest.config.ts',
  'vitest.shard.config.ts',
  'vitest.bench.config.ts',
  'vitest.store.config.ts',
];
const codeFiles = ['**/*.{ts,cts,mts,tsx,js,cjs,mjs,jsx}'];
const metadataIncompatibleRules = Object.fromEntries(
  [
    ...new Set(
      obsidianmd.configs.recommendedWithLocalesEn.flatMap((config) =>
        Object.keys(config.rules ?? {}).filter((rule) => !rule.includes('/')),
      ),
    ),
    ...Object.keys(sonarjs.configs.recommended.rules as Readonly<Record<string, unknown>>),
  ].map((rule) => [rule, 'off'] as const),
);

/** The options eslint-plugin-obsidianmd's recommended config gives a rule, without its severity. */
function obsidianRuleOptions(rule: string): unknown[] {
  for (const config of obsidianmd.configs.recommendedWithLocalesEn) {
    const entry = config.rules?.[rule];
    if (Array.isArray(entry)) return entry.slice(1);
  }
  throw new Error(`eslint-plugin-obsidianmd no longer configures ${rule}.`);
}

// Keep the host's restricted globals when adding the task domain restrictions.
const obsidianRestrictedGlobals = obsidianRuleOptions('no-restricted-globals');

export default defineConfig(
  globalIgnores([
    'node_modules',
    'dist',
    'coverage',
    'esbuild.config.mjs',
    'version-bump.mjs',
    'versions.json',
    'main.js',
    'pnpm-lock.yaml',
    'tsconfig.json',
    '.ai',
    '.agents',
    '.a5c',
    '.agent',
    '.claude',
    '.codegraph',
    '.codex',
    '.cursor',
    '.forge',
    '.gemini',
    '.opencode',
    '.pi-lens',
    '.pi',
    '.serena',
    '.superpowers',
    '.worktrees',
    '.zed',
    'dev-vault-tasks',
    'docs',
  ]),
  {
    languageOptions: {
      globals: {
        ...globals.browser,
      },
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            'eslint.config.mts',
            'eslint-project-policy.mts',
            'manifest.json',
            'commitlint.config.mjs',
            'dependency-cruiser.config.cjs',
            'stylelint.config.mjs',
            'release-check.mjs',
            'release-artifacts.mjs',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.json'],
      },
    },
  },
  ...obsidianmd.configs.recommendedWithLocalesEn,
  sonarjs.configs.recommended,
  {
    files: ['api.d.ts'],
    // These named aliases are the portable public contract, not redundant implementation types.
    rules: { 'sonarjs/redundant-type-aliases': 'off' },
  },
  {
    files: ['**/*.ts', 'tooling/performance/**/*.mts'],
    rules: {
      // Complexity budgets (cyclomatic + cognitive), mirrors the reference TypeScript template.
      complexity: ['error', 10],
      'sonarjs/cognitive-complexity': ['error', 10],
      'max-depth': ['error', 4],
      'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
      'max-params': ['error', 4],
      'max-statements': ['error', 30],

      'array-callback-return': 'error',
      curly: ['error', 'all'],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-else-return': ['error', { allowElseIf: false }],
      'no-new-wrappers': 'error',
      'no-param-reassign': 'error',
      'no-throw-literal': 'error',
      'no-unused-vars': 'off',
      'object-shorthand': ['error', 'always'],
      'prefer-const': ['error', { destructuring: 'all', ignoreReadBeforeAssign: false }],
      'prefer-template': 'error',
      'require-atomic-updates': 'error',

      '@typescript-eslint/array-type': ['error', { default: 'array-simple' }],
      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/explicit-function-return-type': [
        'error',
        {
          allowExpressions: true,
          allowHigherOrderFunctions: true,
          allowTypedFunctionExpressions: true,
        },
      ],
      '@typescript-eslint/no-confusing-void-expression': [
        'error',
        { ignoreArrowShorthand: false, ignoreVoidOperator: false },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': [
        'error',
        { ignoreIIFE: false, ignoreVoid: false },
      ],
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: true }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/prefer-nullish-coalescing': 'error',
      '@typescript-eslint/prefer-optional-chain': 'error',
      '@typescript-eslint/prefer-readonly': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        { allowString: false, allowNumber: false, allowNullableObject: false },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
    },
  },
  {
    files: codeFiles,
    plugins: { regexp },
    rules: {
      'regexp/no-dupe-disjunctions': 'error',
      'regexp/no-contradiction-with-assertion': 'error',
      'regexp/no-empty-lookarounds-assertion': 'error',
      'regexp/no-missing-g-flag': 'error',
      'regexp/no-useless-backreference': 'error',
      'regexp/no-useless-dollar-replacements': 'error',
      'regexp/strict': 'error',
    },
  },
  {
    // A finding is fixed where it is reported, never silenced in place.
    files: codeFiles,
    rules: {
      'eslint-comments/no-use': ['error', { allow: [] }],
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-check': false, 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true },
      ],
    },
  },
  {
    files: testFiles,
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      'max-lines-per-function': 'off',
      'max-statements': 'off',
      'sonarjs/cognitive-complexity': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
    },
  },
  {
    files: ['src/tasks/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./|\\.\\./\\.\\./markdown/tagSyntax$)',
              message: 'Task domain may import sibling domain modules and shared pure tag syntax.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date']",
          message: 'Task domain receives time through explicit values or a Clock port.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Task domain receives time through explicit values or a Clock port.',
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: 'Task domain receives time through explicit values or a Clock port.',
        },
      ],
      'no-restricted-globals': [
        'error',
        ...obsidianRestrictedGlobals,
        { name: 'window', message: 'Task domain cannot depend on browser ambient state.' },
        { name: 'document', message: 'Task domain cannot depend on browser ambient state.' },
      ],
    },
  },
  {
    files: ['src/tasks/domain/recurrence.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./|rrule$)',
              message:
                'The recurrence engine may import only sibling domain modules and the deterministic rrule boundary.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length!=1]",
          message:
            'The recurrence engine may construct Date only from one explicit UTC-derived value.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Task domain receives time through explicit values or a Clock port.',
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: 'Task domain receives time through explicit values or a Clock port.',
        },
      ],
    },
  },
  {
    files: ['src/tasks/application/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./|\\.\\./domain/|\\.\\./\\.\\./notes/NoteSourceApi$)',
              message:
                'Task application may depend only on domain contracts and application ports.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date']",
          message: 'Task application receives time through its Clock port.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Task application receives time through its Clock port.',
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: 'Task application receives time through its Clock port.',
        },
      ],
      'no-restricted-globals': [
        'error',
        ...obsidianRestrictedGlobals,
        { name: 'window', message: 'Task application cannot depend on browser ambient state.' },
        { name: 'document', message: 'Task application cannot depend on browser ambient state.' },
      ],
    },
  },
  {
    files: ['src/tasks/infrastructure/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'obsidian',
              importNames: ['Notice'],
              message: 'Task infrastructure returns structured results; presentation owns Notice.',
            },
          ],
          patterns: [
            {
              regex: '^(?:\\.\\.?/)+(?:panels|ui|views)(?:/|$)',
              message: 'Task infrastructure must not depend on presentation modules.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'src/code-block/**/*.ts',
      'src/panels/**/*.ts',
      'src/ui/**/*.ts',
      'src/views/**/*.ts',
      'src/settings/SettingsTab.ts',
      'src/settings/sections/**/*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?:\\.\\.?/)+tasks/(?:application|domain|infrastructure)(?:/|$)',
              message: 'Presentation imports task contracts only through src/tasks/index.ts.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='process']",
          message:
            'Presentation sends task commands through TaskApplicationApi; it does not write.',
        },
        {
          selector: "MemberExpression[computed=true][property.value='process']",
          message:
            'Presentation sends task commands through TaskApplicationApi; it does not write.',
        },
      ],
    },
  },
  {
    // Node programs outside the plugin bundle. The community directory's review skips them, and
    // eslint-plugin-obsidianmd's configuration guide turns no-nodejs-modules off for scripts that
    // are not plugin code. They print through process streams, so every other rule still applies.
    files: [
      '*.cjs',
      'release-check.mjs',
      'release-artifacts.mjs',
      'tooling/command-eval.mjs',
      'tooling/command-subscription.mjs',
      'test/command-live/live.ts',
      'tooling/check-css.mjs',
      'tooling/css-policy.mjs',
      'tooling/css-contracts.mjs',
      'tooling/verify-changes.mjs',
      'tooling/verification-receipt.mjs',
      'tooling/release-automation.mjs',
      'tooling/published-metadata.mjs',
      'tooling/regex-audit.mjs',
      'tooling/regex-audit-process.mjs',
      'tooling/regex-audit-policy.mjs',
      'tooling/performance/fixture.mts',
      'tooling/performance/transaction.mts',
      'tooling/profile.mjs',
      'tooling/performance/build.mts',
      'tooling/performance/driver.mts',
      'tooling/performance/runner.mts',
      'tooling/performance/cli.mts',
      'tooling/performance/cpu.mts',
      'tooling/performance/recovery.mts',
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      'obsidianmd/no-nodejs-modules': 'off',
    },
  },
  {
    files: ['package.json', 'i18n/*.json'],
    language: 'json/json',
    plugins: { json },
    rules: {
      ...metadataIncompatibleRules,
      ...json.configs.recommended.rules,
    },
  },
  {
    files: ['manifest.json'],
    rules: {
      ...metadataIncompatibleRules,
      'obsidianmd/validate-manifest': 'error',
    },
  },
  {
    files: ['LICENSE'],
    rules: {
      ...metadataIncompatibleRules,
      'obsidianmd/validate-license': 'error',
    },
  },
  {
    plugins: { 'project-policy': { rules: { ambient: projectAmbientRule } } },
  },
  {
    files: [
      'src/panels/projects/**/*.ts',
      'src/panels/calendar/**/*.ts',
      'src/panels/center/**/*.ts',
      'src/panels/statistics/StatisticsMode.ts',
      'src/panels/statistics/StatisticsControls.ts',
      'src/panels/statistics/StatisticsSections.ts',
      'src/panels/statistics/StatisticsEvidence.ts',
      'src/panels/statistics/StatisticsWorkScheduler.ts',
      'src/panels/statistics/StatisticsCharts.ts',
      'src/panels/statistics/TanStackStatisticsChart.ts',
      'src/panels/left/**/*.ts',
      'src/panels/right/**/*.ts',
      'src/panels/task-list/**/*.ts',
      'src/ui/projectActions.ts',
      'src/views/CompactPaneAccess.ts',
      'src/settings/sections/**/*.ts',
    ],
    rules: { 'project-policy/ambient': ['error', 'owner'] },
  },
  {
    files: [
      'src/panels/statistics/statisticsFormat.ts',
      'src/statistics/index.ts',
      'src/statistics/statisticsAllocation.ts',
      'src/statistics/statisticsTimeline.ts',
      'src/statistics/statisticsCalendar.ts',
      'src/statistics/statisticsChartModel.ts',
      'src/statistics/statisticsDataset.ts',
      'src/statistics/statisticsDependencies.ts',
      'src/statistics/statisticsEvidence.ts',
      'src/statistics/statisticsFlow.ts',
      'src/statistics/statisticsDates.ts',
      'src/statistics/statisticsIntervals.ts',
      'src/statistics/statisticsPatterns.ts',
      'src/statistics/statisticsProjects.ts',
      'src/statistics/statisticsSession.ts',
      'src/statistics/statisticsTime.ts',
      'src/statistics/statisticsViews.ts',
      'src/statistics/statisticsWork.ts',
      'src/statistics/types.ts',
      'src/collectionSteps.ts',
      'src/task-lists/TaskListSelector.ts',
      'src/task-lists/taskNodeMembership.ts',
      'src/task-lists/taskKanbanSettings.ts',
      'src/task-lists/taskCanvasSettings.ts',
      'src/task-lists/taskCanvasModel.ts',
      'src/task-lists/taskCanvasRows.ts',
      'src/task-lists/taskKanbanModel.ts',
      'src/tasks/domain/taskOccupiedDates.ts',
      'src/tags/effectiveTagGroups.ts',
      'src/task-lists/todayTaskCategory.ts',
      'src/tasks/infrastructure/search/TaskSearchRuntime.ts',
      'src/tasks/infrastructure/taskSnapshotEquality.ts',
      'src/tasks/domain/taskSearchTypes.ts',
      'src/tasks/domain/searchMatchPolicy.ts',
      'src/markdown/searchText.ts',
      'src/markdown/taskDescriptionStructure.ts',
      'src/ui/commentPreview.ts',
      'src/ui/wikiLinkInput.ts',
      'src/ui/taskDescriptionExcerptRanges.ts',
      'src/markdown/searchTextTypes.ts',
      'src/tasks/domain/taskSearchProjection.ts',
      'src/tasks/domain/taskLineHtmlRanges.ts',
      'src/tasks/domain/taskDuration.ts',
      'src/tasks/domain/taskInputTypes.ts',
      'src/tasks/domain/taskInputInspection.ts',
      'src/tasks/domain/taskInputGuards.ts',
      'src/tasks/domain/taskInputFragments.ts',
      'src/tasks/domain/taskInputClock.ts',
      'src/tasks/domain/recurrenceInputTypes.ts',
      'src/tasks/application/RecurrenceInputParser.ts',
      'src/tasks/infrastructure/input/RecurrenceTextInputParser.ts',
      'src/tasks/infrastructure/input/recurrence/RecurrenceInputLocale.ts',
      'src/tasks/infrastructure/input/recurrence/englishRecurrenceInput.ts',
      'src/tasks/infrastructure/input/recurrence/russianRecurrenceInput.ts',
      'src/tasks/infrastructure/input/recurrence/chineseRecurrenceInput.ts',
      'src/tasks/infrastructure/input/recurrence/chineseClockInput.ts',
      'src/tasks/domain/taskInputState.ts',
      'src/tasks/domain/taskInputProjection.ts',
      'src/tasks/domain/taskInputRecurrence.ts',
      'src/tasks/domain/taskInputBody.ts',
      'src/tasks/application/TaskInputRecognizer.ts',
      'src/tasks/application/TaskCreatePreviewPort.ts',
      'src/tasks/application/TaskEditPreparationApi.ts',
      'src/tasks/application/TaskCreatePreparationApi.ts',
      'src/tasks/application/TaskCreateTreeBuilder.ts',
      'src/tasks/infrastructure/markdown/MarkdownTaskEditPreparation.ts',
      'src/tasks/infrastructure/markdown/MarkdownTaskCreatePreview.ts',
      'src/tasks/domain/commentText.ts',
      'src/tasks/domain/commentSource.ts',
      'src/tasks/domain/taskHierarchy.ts',
      'src/tasks/infrastructure/markdown/taskBlockCommands.ts',
      'src/tasks/infrastructure/markdown/taskHierarchyTransfer.ts',
      'src/tasks/application/TaskSourceCopyApi.ts',
      'src/tasks/infrastructure/markdown/preparedSourceCopies.ts',
      'src/tasks/infrastructure/markdown/preparedSourceGraft.ts',
      'src/tasks/infrastructure/markdown/taskMergePreservation.ts',
      'src/markdown/sourceReferences.ts',
      'src/markdown/fences.ts',
      'src/markdown/frontmatterRange.ts',
      'src/markdown/exactSourceMetadata.ts',
      'src/notes/NoteSourceApi.ts',
      'src/notes/noteApi.ts',
      'src/integrations/noteReceipt.ts',
      'src/tasks/infrastructure/markdown/taskSourceListItems.ts',
      'src/projects/projectGroupCollapse.ts',
      'src/projects/projectStats.ts',
      'src/projects/projectMetadataPolicy.ts',
      'src/apiClient/projects.ts',
      'src/projects/projectTableModel.ts',
      'src/projects/projectKanbanModel.ts',
      'src/task-lists/taskTimelineModel.ts',
      'src/task-lists/taskTimelineSettings.ts',
      'src/task-lists/taskCollectionSettings.ts',
      'src/projects/projectTimelineModel.ts',
      'src/projects/projectTimelineAxis.ts',
      'src/projects/projectTimelineViewport.ts',
      'src/projects/projectTimelineEdits.ts',
      'src/projects/projectTimelineEndpointEdits.ts',
      'src/panels/projects/projectOverviewCells.ts',
      'src/panels/projects/projectTableSelection.ts',
      'src/panels/projects/projectTableViewport.ts',
      'src/panels/projects/projectKanbanRows.ts',
      'src/panels/projects/projectTimelineRowModel.ts',
      'src/panels/projects/projectTimelineRangeSource.ts',
      'src/panels/virtualization/rowViewport.ts',
      'src/panels/virtualization/indexedRowGeometry.ts',
      'src/panels/virtualization/logicalScrollWindow.ts',
      'src/panels/calendar/calendarPolicy.ts',
      'src/panels/calendar/calendarDateNavigation.ts',
      'src/panels/calendar/visibleCalendarDates.ts',
      'src/panels/calendar/calendarContent.ts',
      'src/ui/calendarEditWitness.ts',
      'src/ui/calendarOwnedTask.ts',
      'src/ui/pointerRelease.ts',
      'src/views/timegrid/timedEditPlanning.ts',
      'src/views/calendarDayModel.ts',
      'src/views/panelTitle.ts',
      'src/views/taskGrouping.ts',
      'src/task-lists/taskSearchOrganization.ts',
      'src/panels/center/SearchViewState.ts',
      'src/panels/center/taskSearchDestination.ts',
      'src/tasks/infrastructure/search/taskSearchContext.ts',
      'src/tasks/domain/taskSearchMetadata.ts',
      'src/tasks/domain/taskOccurrence.ts',
      'src/panels/task-list/taskListRows.ts',
      'src/panels/task-list/taskDailyRows.ts',
      'src/panels/task-list/taskRevealRows.ts',
      'src/task-lists/taskLinkValues.ts',
      'src/markdown/linkTarget.ts',
      'src/panels/task-list/taskRowSelection.ts',
      'src/panels/task-list/taskOccurrenceSelection.ts',
      'src/projects/ProjectMutationSession.ts',
      'src/settings/viewStatePaths.ts',
      'src/settings/taskViewTabs.ts',
      'src/settings/migrateTaskViewTabs.ts',
      'src/settings/tagViewState.ts',
      'src/settings/tagFilters.ts',
      'src/markdown/tagSyntax.ts',
      'src/rules/ruleRunIssues.ts',
      'src/rules/ruleRunNotice.ts',
      'src/ai/commandRecovery.ts',
      'src/ai/CommandEvidence.ts',
      'src/ai/commandHistoryMetadata.ts',
      'src/ai/CommandSessionStore.ts',
    ],
    rules: { 'project-policy/ambient': ['error', 'pure'] },
  },
  {
    files: ['tooling/mcp-eval.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['tooling/*.mjs', 'tooling/performance/**/*.{ts,mts}'],
    languageOptions: {
      parserOptions: { projectService: false, project: './tooling/tsconfig.json' },
    },
  },
  prettier,
  {
    // eslint-config-prettier turns this off because Prettier may split an expression so that it
    // fires. Lint and format run as separate steps, so a conflict is fixed in the code instead.
    files: codeFiles,
    rules: { 'no-unexpected-multiline': 'error' },
  },
);
