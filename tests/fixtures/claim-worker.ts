import { loadConfig } from '../../src/config/load.js';
import { openDb } from '../../src/db/db.js';
import { claim, complete } from '../../src/queue/queue.js';

// Separate process for the cross-process claim test: claims until the lane is empty and
// prints the claimed job ids as JSON.

const [file, owner] = process.argv.slice(2);
if (!file || !owner) throw new Error('usage: claim-worker <dbFile> <owner>');
const db = await openDb(loadConfig(), file);
// Start together: wait for the next whole second so all workers contend for the same rows.
await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000)));
const ids: number[] = [];
for (;;) {
  const job = await claim(db, 'cpu', owner, 60_000);
  if (!job) break;
  ids.push(job.id);
  await complete(db, job.id, owner);
}
await db.$disconnect();
process.stdout.write(JSON.stringify(ids));
