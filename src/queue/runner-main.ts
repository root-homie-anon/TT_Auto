import 'dotenv/config';
import { loadConfig } from '../config/load.js';
import { openDb } from '../db/db.js';
import { killAllChildren } from '../proc/run.js';
import { testHandlers, type HandlerMap } from './handlers.js';
import { startRunner } from './runner.js';

// Entry point for the job runner.

const config = loadConfig();
const db = await openDb(config);

// Stages register their handlers here as they land.
const handlers: HandlerMap = { ...testHandlers };

const log = (msg: string): void => console.log(`${new Date().toISOString()} ${msg}`);

const runner = startRunner(db, config, handlers, {
  log,
  onParked: async (jobId, videoId, error) => {
    if (videoId) {
      await db.video.updateMany({
        where: { id: videoId },
        data: { status: 'failed', failReason: `job ${jobId} parked: ${error}` },
      });
    }
    log(`ALERT job ${jobId}${videoId ? ` (video ${videoId})` : ''} parked: ${error}`);
  },
});

let shuttingDown = false;
const shutdown = (sig: string): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${sig} received; shutting down`);
  runner
    .stop()
    .catch((e: unknown) => log(`stop failed: ${String(e)}`))
    .finally(() => {
      killAllChildren();
      void db.$disconnect().finally(() => process.exit(0));
    });
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Windows consoles deliver Ctrl+Break as SIGBREAK and have no SIGTERM.
process.on('SIGBREAK', () => shutdown('SIGBREAK'));
