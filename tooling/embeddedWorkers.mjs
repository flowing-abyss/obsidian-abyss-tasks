import { transform } from 'esbuild';

export const embeddedWorkers = new Map([
  ['abyss-task-search-worker', 'src/tasks/infrastructure/search/taskSearch.worker.ts'],
  ['abyss-rules-worker', 'src/rules/rules.worker.ts'],
]);

/** Let esbuild parse the string constant and emit the module for development and Vitest.
 * @param {string} source
 */
export async function workerSourceModule(source) {
  const { code } = await transform('export default () => WORKER_SOURCE;', {
    define: { WORKER_SOURCE: JSON.stringify(source) },
    target: 'es2021',
    charset: 'utf8',
  });
  return code;
}
