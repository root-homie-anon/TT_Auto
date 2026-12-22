import { z } from 'zod';
import type { Channel } from '../channels/schema.js';
import { normalize } from '../compliance/text.js';
import type { Db } from '../db/db.js';
import { parseCsv } from './csv.js';
import { growthConceptSchema } from './types.js';

// Stage 8 intake: the owner's exported or pasted numbers. Every file is checked in full before
// anything is written, and importing the same file twice changes nothing.

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'write dates as YYYY-MM-DD')
  .transform((text, ctx) => {
    const date = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
      ctx.addIssue({ code: 'custom', message: `${text} is not a real date` });
      return z.NEVER;
    }
    return date;
  });
const amount = z
  .string()
  .transform((text) => text.replace(/^\$|,|%$/g, ''))
  .pipe(z.string().regex(/^\d+(\.\d+)?$/, 'write the full number, not 1.2K'))
  .transform(Number);
const count = amount.pipe(z.number().int());

const accountRow = z.strictObject({
  channel: z.string(),
  date: day,
  followers: count,
  affiliateStatus: z.string().default('none'),
  commissionUsd: amount.optional(),
});

const videoRow = z.strictObject({
  /** The id in the package's meta.json, or the TikTok link once it is known. */
  video: z.string(),
  date: day,
  views: count,
  url: z.url({ protocol: /^https$/, hostname: /(^|\.)tiktok\.com$/ }).optional(),
  posted: day.optional(),
  avgWatchS: amount.optional(),
  completionPct: amount.pipe(z.number().max(100)).optional(),
  likes: count.optional(),
  comments: count.optional(),
  shares: count.optional(),
  follows: count.optional(),
  clicks: count.optional(),
  orders: count.optional(),
  commissionUsd: amount.optional(),
});

function readRows<T>(csv: string, schema: z.ZodType<T>): { line: number; row: T }[] {
  return parseCsv(csv).rows.map(({ line, cells }) => {
    const parsed = schema.safeParse(cells);
    if (parsed.success) return { line, row: parsed.data };
    const problems = parsed.error.issues.map((i) =>
      [i.path.join('.'), i.message].filter(Boolean).join(': '),
    );
    throw new Error(`line ${line}: ${problems.join('; ')}`);
  });
}

export async function importAccounts(
  db: Db,
  channels: readonly Channel[],
  csv: string,
): Promise<number> {
  const rows = readRows(csv, accountRow).map(({ line, row }) => {
    const channel = channels.find((c) => c.slug === row.channel);
    if (!channel) throw new Error(`line ${line}: no channel '${row.channel}'`);
    return { channel, row };
  });
  await db.$transaction(async (tx) => {
    for (const { channel, row } of rows) {
      const account = await tx.account.upsert({
        where: { channelSlug: channel.slug },
        create: { channelSlug: channel.slug, handle: channel.tiktokHandle },
        update: {},
      });
      await tx.accountSnapshot.deleteMany({
        where: { accountId: account.id, capturedAt: row.date },
      });
      await tx.accountSnapshot.create({
        data: {
          accountId: account.id,
          capturedAt: row.date,
          followers: row.followers,
          affiliateStatus: row.affiliateStatus,
          commissionUsd: row.commissionUsd ?? null,
          source: 'csv',
        },
      });
    }
  });
  return rows.length;
}

export async function importVideoMetrics(db: Db, csv: string): Promise<number> {
  const rows = readRows(csv, videoRow);
  await db.$transaction(async (tx) => {
    for (const { line, row } of rows) {
      const { video: key, date, url, posted, ...metrics } = row;
      const video = await tx.video.findFirst({ where: { OR: [{ id: key }, { tiktokUrl: key }] } });
      if (!video) throw new Error(`line ${line}: no video '${key}'`);
      if (video.status === 'packaged') {
        await tx.video.update({
          where: { id: video.id },
          data: { status: 'posted', postedAt: posted ?? date, tiktokUrl: url ?? null },
        });
      } else if (video.status === 'posted') {
        await tx.video.update({
          where: { id: video.id },
          data: { ...(url && { tiktokUrl: url }), ...(posted && { postedAt: posted }) },
        });
      } else {
        // Numbers for a video the gate never passed mean the wrong id, or a post that skipped the gate.
        throw new Error(
          `line ${line}: video '${key}' is '${video.status}', so it cannot have been posted`,
        );
      }
      await tx.videoMetrics.deleteMany({ where: { videoId: video.id, capturedAt: date } });
      await tx.videoMetrics.create({
        data: { ...metrics, videoId: video.id, capturedAt: date, source: 'csv' },
      });
    }
  });
  return rows.length;
}

/**
 * Replaces the video's stored comments with this list, one comment per line. Pasting only the new
 * ones would lose the rest, so a shorter list is refused unless `allowFewer` is set.
 */
export async function importComments(
  db: Db,
  videoKey: string,
  text: string,
  { allowFewer = false }: { allowFewer?: boolean } = {},
): Promise<number> {
  const video = await db.video.findFirst({
    where: { OR: [{ id: videoKey }, { tiktokUrl: videoKey }] },
  });
  if (!video) throw new Error(`no video '${videoKey}'`);
  const items = video.mode === 'growth' ? growthConceptSchema.parse(video.concept).items : [];
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  await db.$transaction(async (tx) => {
    const stored = await tx.comment.count({ where: { videoId: video.id } });
    if (lines.length < stored && !allowFewer) {
      throw new Error(
        `the list has ${lines.length} comments but ${stored} are stored; paste the full list`,
      );
    }
    await tx.comment.deleteMany({ where: { videoId: video.id } });
    await tx.comment.createMany({
      data: lines.map((line) => ({
        videoId: video.id,
        text: line,
        category: itemNamed(line, items),
      })),
    });
  });
  return lines.length;
}

/** The one item a comment names, or null when it names none or several. */
export function itemNamed(comment: string, items: readonly string[]): string | null {
  const said = words(comment);
  const lastWords = items.map((item) => words(item).at(-1));
  const named = items.filter((item, i) => {
    if (` ${said.join(' ')} `.includes(` ${words(item).join(' ')} `)) return true;
    // "got the radio" means the hand-crank radio, as long as only one item ends in that word.
    const last = lastWords[i];
    return (
      last !== undefined && said.includes(last) && lastWords.filter((w) => w === last).length === 1
    );
  });
  return named.length === 1 ? (named[0] ?? null) : null;
}

function words(text: string): string[] {
  return (normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []).map((w) =>
    w.length > 3 ? w.replace(/s$/, '') : w,
  );
}

export interface ItemTally {
  item: string;
  comments: number;
}

/** What viewers of a channel say they got, most named first. Feeds product selection. */
export async function tallyItems(
  db: Db,
  channelSlug: string,
): Promise<{ items: ItemTally[]; unmatched: number }> {
  const groups = await db.comment.groupBy({
    by: ['category'],
    where: { video: { account: { channelSlug } } },
    _count: true,
  });
  const items = groups
    .flatMap((g) => (g.category === null ? [] : [{ item: g.category, comments: g._count }]))
    .sort((a, b) => b.comments - a.comments || a.item.localeCompare(b.item));
  return { items, unmatched: groups.find((g) => g.category === null)?._count ?? 0 };
}
