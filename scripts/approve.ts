import 'dotenv/config';
import { readLastRun, readVideoQueue } from '../src/shared/state.js';
import { APPROVAL_WINDOW_HOURS, cancelApproval, writeApproval } from '../src/shared/approval.js';
import { resolveApprovalSelection } from '../src/poster/approve-cli.js';

/**
 * Operator approve CLI (D2d) — the command-line counterpart to the dashboard
 * approval panel (D2c). Writes the per-run auto-post gate file consumed by the
 * poster (D2b), per `docs/architecture/auto-post-gate.md`. Approval is granular
 * by design (§1): the operator passes each videoId explicitly — there is no
 * "approve all". The gate only causes posting when `features.autoPost` is on.
 *
 * All selection logic lives in `src/poster/approve-cli.ts` (tested); this shell
 * only parses argv, reads state, and reports.
 */
function listQueue(): void {
  const runId = readLastRun()?.runId;
  console.log(`Current run: ${runId ?? '(no pipeline run found)'}`);
  const queue = readVideoQueue();
  if (queue.length === 0) {
    console.log('No post_ready videos in the queue.');
    return;
  }
  console.log('Post-ready videos (videoId  product):');
  for (const v of queue) {
    console.log(`  ${v.productId}  ${v.productName.slice(0, 60)}`);
  }
}

function printUsage(): void {
  console.log("Approve the current run's videos for auto-posting (writes the gate file).\n");
  console.log('Usage:');
  console.log('  tsx scripts/approve.ts <videoId> [<videoId> ...]   approve specific videos');
  console.log("  tsx scripts/approve.ts --list                      list this run's post_ready videos");
  console.log('  tsx scripts/approve.ts --cancel                    cancel a pending approval\n');
  console.log('Approval is granular — pass each videoId explicitly (no "approve all").');
  console.log(
    `The gate is valid for ${APPROVAL_WINDOW_HOURS}h and only posts when features.autoPost is on.\n`,
  );
  listQueue();
}

function main(): void {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printUsage();
    return;
  }

  if (args[0] === '--list') {
    listQueue();
    return;
  }

  if (args[0] === '--cancel') {
    console.log(cancelApproval() ? 'Pending approval cancelled.' : 'No pending approval to cancel.');
    return;
  }

  const runId = readLastRun()?.runId;
  if (!runId) {
    console.error('No pipeline run found (state/last-run.json missing). Run the pipeline first.');
    process.exit(1);
  }

  const { approvedVideos, unknownIds, duplicateIds } = resolveApprovalSelection(
    args,
    readVideoQueue(),
  );

  if (unknownIds.length > 0) {
    console.error(
      `Unknown videoId(s) not in this run's post_ready queue: ${unknownIds.join(', ')}`,
    );
    console.error('Run "tsx scripts/approve.ts --list" to see valid ids. No approval written.');
    process.exit(1);
  }

  if (duplicateIds.length > 0) {
    console.warn(`Ignoring duplicate videoId(s): ${[...new Set(duplicateIds)].join(', ')}`);
  }

  const approval = writeApproval({ runId, approvedVideos, source: 'cli' });
  console.log(
    `Approved ${approval.approvedVideos.length} video(s) for run ${approval.runId} ` +
      `(expires ${approval.expiresAt}).`,
  );
  for (const v of approval.approvedVideos) {
    console.log(`  ${v.videoId}  ${v.title.slice(0, 60)}`);
  }
}

main();
