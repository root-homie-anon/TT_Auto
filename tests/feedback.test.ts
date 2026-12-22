import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadChannels } from '../src/channels/load.js';
import { loadConfig } from '../src/config/load.js';
import {
  importAccounts,
  importComments,
  importVideoMetrics,
  itemNamed,
  tallyItems,
} from '../src/stages/feedback.js';
import { cleanVideo } from './helpers/growth.js';
import { tempDb, type TempDb } from './helpers/temp-db.js';

const channels = loadChannels(loadConfig());
const items = ['hand-crank radio', 'water filter', 'headlamp', 'power bank'];
let tmp: TempDb;
beforeEach(async () => {
  tmp = await tempDb();
});
afterEach(() => tmp.cleanup());

async function video(status = 'packaged'): Promise<string> {
  const { concept } = cleanVideo();
  const row = await tmp.db.video.create({
    data: {
      account: {
        connectOrCreate: {
          where: { channelSlug: 'survival' },
          create: { channelSlug: 'survival', handle: '' },
        },
      },
      mode: 'growth',
      format: concept.format,
      status,
      concept: { ...concept, items },
    },
  });
  return row.id;
}

describe('account import', () => {
  it('stores a follower count', async () => {
    await importAccounts(tmp.db, channels, 'channel,date,followers\nsurvival,2026-12-22,"1,204"\n');
    expect((await tmp.db.accountSnapshot.findFirst())?.followers).toBe(1204);
  });

  it('replaces the row for a day already imported', async () => {
    await importAccounts(tmp.db, channels, 'channel,date,followers\nsurvival,2026-12-22,10');
    await importAccounts(tmp.db, channels, 'channel,date,followers\nsurvival,2026-12-22,12');
    expect((await tmp.db.accountSnapshot.findMany()).map((s) => s.followers)).toEqual([12]);
  });

  it('writes nothing when a later line is wrong', async () => {
    const csv = 'channel,date,followers\nsurvival,2026-12-21,10\nsurvival,2026-02-30,12';
    await importAccounts(tmp.db, channels, csv).catch(() => undefined);
    expect(await tmp.db.accountSnapshot.count()).toBe(0);
  });

  it.each([
    [
      'an abbreviated number',
      'channel,date,followers\nsurvival,2026-12-22,1.2K',
      /line 2: followers: write the full number/,
    ],
    [
      'an unknown channel',
      'channel,date,followers\nsurvial,2026-12-22,1',
      /line 2: no channel 'survial'/,
    ],
    [
      'a misspelled column',
      'channel,date,followers,comission\nsurvival,2026-12-22,1,5',
      /line 2: .*comission/,
    ],
    [
      'an unquoted thousands comma',
      'channel,date,followers\nsurvival,2026-12-22,1,204',
      /line 2: 4 values for 3 columns/,
    ],
  ])('names the line for %s', async (_, csv, message) => {
    await expect(importAccounts(tmp.db, channels, csv)).rejects.toThrow(message);
  });
});

describe('video import', () => {
  it('marks a packaged video as posted', async () => {
    const id = await video();
    await importVideoMetrics(
      tmp.db,
      `video,date,views,url\n${id},2026-12-22,900,https://www.tiktok.com/@x/video/1`,
    );
    expect(await tmp.db.video.findUnique({ where: { id } })).toMatchObject({
      status: 'posted',
      tiktokUrl: 'https://www.tiktok.com/@x/video/1',
    });
  });

  it('finds a posted video by its link', async () => {
    const id = await video();
    await importVideoMetrics(
      tmp.db,
      `video,date,views,url\n${id},2026-12-22,900,https://www.tiktok.com/@x/video/1`,
    );
    await importVideoMetrics(
      tmp.db,
      'video,date,views\nhttps://www.tiktok.com/@x/video/1,2026-12-23,1500',
    );
    expect((await tmp.db.videoMetrics.findMany()).map((m) => m.views)).toEqual([900, 1500]);
  });

  it('refuses numbers for a video the gate rejected', async () => {
    const id = await video('rejected');
    await expect(
      importVideoMetrics(tmp.db, `video,date,views\n${id},2026-12-22,9`),
    ).rejects.toThrow(/is 'rejected'/);
  });

  it('reads a completion rate written as a percentage', async () => {
    const id = await video();
    await importVideoMetrics(tmp.db, `video,date,views,completionPct\n${id},2026-12-22,900,41.5%`);
    expect((await tmp.db.videoMetrics.findFirst())?.completionPct).toBe(41.5);
  });
});

describe('comment import', () => {
  it('tallies what viewers got, most named first', async () => {
    await importComments(
      tmp.db,
      await video('posted'),
      'Got the radio!\nwater filter\nHeadlamps lol\nradio again\nfirst',
    );
    expect(await tallyItems(tmp.db, 'survival')).toEqual({
      items: [
        { item: 'hand-crank radio', comments: 2 },
        { item: 'headlamp', comments: 1 },
        { item: 'water filter', comments: 1 },
      ],
      unmatched: 1,
    });
  });

  it('stores the same list once when imported twice', async () => {
    const id = await video('posted');
    await importComments(tmp.db, id, 'radio\nradio');
    await importComments(tmp.db, id, 'radio\nradio');
    expect(await tmp.db.comment.count()).toBe(2);
  });

  it('keeps stored comments when the new list is shorter', async () => {
    const id = await video('posted');
    await importComments(tmp.db, id, 'radio\nheadlamp');
    await importComments(tmp.db, id, 'water filter').catch(() => undefined);
    expect(await tmp.db.comment.count()).toBe(2);
  });
});

describe('matching a comment to an item', () => {
  it.each([
    ['HAND CRANK RADIO 😂', 'hand-crank radio'],
    ['two power banks please', 'power bank'],
    ['got the headlamp, wanted the radio', null],
    ['radioactive', null],
    ['banking on it', null],
  ])('%s -> %s', (comment, expected) => {
    expect(itemNamed(comment, items)).toBe(expected);
  });

  it('does not guess when two items end in the same word', () => {
    expect(itemNamed('got the light', ['camp light', 'book light'])).toBeNull();
  });
});
