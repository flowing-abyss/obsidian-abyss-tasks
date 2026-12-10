export { bind } from './host.mts';
export { identity, prepareForeground, quit, restoreWindow, verifyWindow } from './window.mts';
import { runRulesPerformance } from '../performance/rules/native';
import { application, diagnostic, fs, type Config } from './host.mts';
import { guard, identify, install, json, restore } from './matrix.mts';

export { identify, install, restore };
export function start(cfg: Config) {
  guard(cfg);
  void (async () => {
    const file = cfg.out + '/rules-performance.json';
    try {
      const report = await runRulesPerformance(application, cfg.scope, () => {
        if (fs.existsSync(cfg.temp + '/cancel')) throw Error('QA cancelled');
      });
      json(file, report);
    } catch (error) {
      json(file, { passed: false, error: diagnostic(error) });
    }
  })();
  return 'Started the native Rules performance workload';
}
