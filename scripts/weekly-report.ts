import 'dotenv/config';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { analyzePerformance, getWeeklyReport } from '../src/analyst/index.js';

/**
 * Weekly report entry point (`npm run weekly-report`). Prints the analyst's
 * report, then runs `analyzePerformance()` — which is not a read: it is the
 * only writer of `analyst-signals.json`, the file `researcher/scorer.ts` and
 * `scriptwriter/prompt-builder.ts` both read. So this ten-line script has a
 * side effect on the next pipeline run's product scoring and script prompts,
 * and the ORDER matters: the report describes the state before the analysis
 * that overwrites it.
 *
 * The guard compares the resolved entry path rather than testing for a bare
 * `import.meta.main`, which Node does not define. Mirrors the other guarded
 * entry points.
 */
export function main(): void {
  console.log(getWeeklyReport());
  console.log('');
  analyzePerformance();
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) {
  main();
}
