import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { loadChannels } from '../channels/load.js';
import { loadConfig } from '../config/load.js';
import { openDb } from '../db/db.js';
import {
  importAccounts,
  importComments,
  importVideoMetrics,
  tallyItems,
} from '../stages/feedback.js';

const USAGE = `usage:
  npm run feedback -- accounts <file.csv>            columns: channel,date,followers[,affiliateStatus,commissionUsd]
  npm run feedback -- videos <file.csv>              columns: video,date,views[,url,posted,avgWatchS,completionPct,likes,comments,shares,follows,clicks,orders,commissionUsd]
  npm run feedback -- comments <video> <file.txt> [--allow-fewer]   the full list, one comment per line
  npm run feedback -- report

<video> is the id in the package's meta.json, or its TikTok link once imported. Dates are YYYY-MM-DD.`;

const config = loadConfig();
const [command, ...args] = process.argv.slice(2);
const [first, second] = args.filter((a) => a !== '--allow-fewer');
const db = await openDb(config);
try {
  if (command === 'accounts' && first) {
    console.log(
      `${await importAccounts(db, loadChannels(config), await readFile(first, 'utf8'))} account rows imported`,
    );
  } else if (command === 'videos' && first) {
    console.log(
      `${await importVideoMetrics(db, await readFile(first, 'utf8'))} video rows imported`,
    );
  } else if (command === 'comments' && first && second) {
    const allowFewer = args.includes('--allow-fewer');
    console.log(
      `${await importComments(db, first, await readFile(second, 'utf8'), { allowFewer })} comments stored`,
    );
  } else if (command === 'report') {
    for (const { slug, name } of loadChannels(config)) {
      const latest = await db.accountSnapshot.findFirst({
        where: { account: { channelSlug: slug } },
        orderBy: { capturedAt: 'desc' },
      });
      const { items, unmatched } = await tallyItems(db, slug);
      console.log(
        `${name}: ${latest ? `${latest.followers} followers on ${latest.capturedAt.toISOString().slice(0, 10)}` : 'no follower count yet'}`,
      );
      for (const { item, comments } of items) console.log(`  ${comments}  ${item}`);
      if (unmatched) console.log(`  ${unmatched}  name no single item`);
    }
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
