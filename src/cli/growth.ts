import 'dotenv/config';
import { loadChannels } from '../channels/load.js';
import { loadConfig } from '../config/load.js';
import { openDb } from '../db/db.js';
import { startGrowthVideo } from '../stages/script.js';

const USAGE = `usage: npm run growth -- <channel> [count]
Creates the channel's next growth episodes and queues their scripts; npm run runner writes them.`;

const config = loadConfig();
const [slug, count = '1'] = process.argv.slice(2);
const channel = loadChannels(config).find((c) => c.slug === slug);
if (!channel || !/^[1-9]\d?$/.test(count)) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  const db = await openDb(config);
  try {
    for (let i = 0; i < Number(count); i++) {
      console.log(await startGrowthVideo(db, config, channel));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}
