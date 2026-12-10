import type { RuleAction, RuleCondition, RuleDefinition, RuleFact } from '../../src/rules';
export function fact(id: string, patch: Partial<RuleFact> = {}): RuleFact {
  return {
    id,
    filePath: 'Tasks.md',
    line: 0,
    title: 'Task',
    status: ' ',
    priority: 'D',
    tags: [],
    onCompletion: 'keep',
    comments: [],
    dependsOn: [],
    linkedNotes: [],
    running: false,
    ...patch,
  };
}
export function definition(condition: RuleCondition, ...actions: RuleAction[]): RuleDefinition {
  return {
    id: 'test',
    name: 'Test',
    when: { id: 'root', kind: 'group', match: 'all', children: [condition] },
    then: actions.length > 0 ? actions : [{ id: 'tag-action', kind: 'addTag', value: '#matched' }],
  };
}
