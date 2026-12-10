import type { RuleCompute } from '../../../src/rules/RuleComputer';
import type { RuleTaskWriter } from '../../../src/rules/RuleTaskWriter';
import type { RulesRuntime } from '../../../src/rules/RulesRuntime';
import type { Audit } from './workload';

interface ObservedPorts {
  compute: RuleCompute;
  write: RuleTaskWriter;
}

/** Count dispatched candidates and write attempts only during the separate, untimed diagnostic iteration. */
export async function auditWork<T>(runtime: RulesRuntime, run: () => Promise<T>): Promise<Audit> {
  const { ports } = runtime as unknown as { ports: ObservedPorts };
  const { compute, write } = ports;
  const counts: Audit = {
    maxSubjects: 0,
    totalSubjects: 0,
    passes: 0,
    workerPasses: 0,
    writes: 0,
    changed: 0,
  };
  ports.compute = async (mode, input, background, signal) => {
    if (mode === 'plan') {
      counts.passes++;
      counts.workerPasses += Number(background);
      counts.totalSubjects += input.subjects.length;
      counts.maxSubjects = Math.max(counts.maxSubjects, input.subjects.length);
    }
    return await compute(mode, input, background, signal);
  };
  ports.write = async (...args) => {
    counts.writes++;
    const outcome = await write(...args);
    counts.changed += Number(outcome.state === 'changed');
    return outcome;
  };
  try {
    await run();
    return counts;
  } finally {
    ports.compute = compute;
    ports.write = write;
  }
}
