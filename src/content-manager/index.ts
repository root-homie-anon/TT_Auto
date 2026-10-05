import { existsSync, mkdirSync, writeFileSync, copyFileSync, statSync } from 'fs';
import { resolve } from 'path';
import { loadConfig, getProjectRoot } from '../shared/config.js';
import {
  readProductQueue,
  writeProductQueue,
  readVideoQueue,
  writeVideoQueue,
  readPosted,
  writePosted,
} from '../shared/state.js';
import type { QueuedProduct, VideoQueueItem, PostedVideo } from '../shared/types.js';
import { postsInTrailingWeek, isAtWeeklyLimit, nextSlotFreesAt } from './posting-window.js';
import { computeNextPostingTime } from './posting-schedule.js';
import { buildHashtags, buildCaption, buildPostingNotes } from './posting-package.js';

function readyDir(productId: string): string {
  const dir = resolve(getProjectRoot(), 'output', 'ready', productId);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getPostsThisWeek(): PostedVideo[] {
  return postsInTrailingWeek(readPosted(), new Date());
}

/**
 * Exported because `buildPostingPackage` answers `null` to this and to two
 * per-product problems alike, so a caller packaging a batch has no other way to
 * tell "stop, the week is full" from "this one product's video is missing".
 */
export function isAtPostingLimit(): boolean {
  const config = loadConfig();
  return isAtWeeklyLimit(getPostsThisWeek().length, config.channel.maxVideosPerWeek);
}

function getNextPostingTime(): string {
  const config = loadConfig();
  const posted = readPosted();
  const lastPostAt =
    posted.length > 0 ? new Date(posted[posted.length - 1]!.postedAt) : null;

  return computeNextPostingTime(lastPostAt, new Date(), {
    minHoursBetweenPosts: config.posting.minHoursBetweenPosts,
    optimalTimes: config.posting.optimalTimes,
  });
}

export function buildPostingPackage(product: QueuedProduct, videoPath: string): VideoQueueItem | null {
  if (isAtPostingLimit()) {
    console.log('[content-manager] Weekly posting limit reached — holding in queue');
    return null;
  }

  // Validate video file exists and is non-empty before packaging
  if (!existsSync(videoPath)) {
    console.error(`[content-manager] Video file not found: ${videoPath}`);
    return null;
  }
  const videoSize = statSync(videoPath).size;
  if (videoSize === 0) {
    console.error(`[content-manager] Video file is empty (0 bytes): ${videoPath}`);
    return null;
  }

  const dir = readyDir(product.tiktokShopId);

  // Copy video to ready folder
  const destVideo = resolve(dir, 'video.mp4');
  copyFileSync(videoPath, destVideo);

  // Generate caption
  const hashtags = buildHashtags(product.category);

  const config = loadConfig();
  const hasAffiliateAccess = !config.channel.pilotProgramActive;

  const caption = buildCaption(product.productName, hashtags, hasAffiliateAccess);

  // Write caption file
  writeFileSync(resolve(dir, 'caption.txt'), caption, 'utf-8');

  // Write product link
  writeFileSync(resolve(dir, 'product-link.txt'), product.productUrl, 'utf-8');

  // Write posting notes
  const suggestedTime = getNextPostingTime();
  const notes = buildPostingNotes({
    productName: product.productName,
    category: product.category,
    score: product.score,
    shopPerformanceScore: product.shopPerformanceScore,
    suggestedPostTimeLabel: new Date(suggestedTime).toLocaleString(),
    hasAffiliateAccess,
  });
  writeFileSync(resolve(dir, 'posting-notes.txt'), notes, 'utf-8');

  const item: VideoQueueItem = {
    productId: product.tiktokShopId,
    productName: product.productName,
    videoPath: destVideo,
    caption,
    hashtags,
    productLink: product.productUrl,
    suggestedPostTime: suggestedTime,
    status: 'post_ready',
    queuedAt: new Date().toISOString(),
  };

  // Add to video queue
  const videoQueue = readVideoQueue();
  videoQueue.push(item);
  writeVideoQueue(videoQueue);

  // Update product status
  const queue = readProductQueue();
  const idx = queue.findIndex((p) => p.id === product.id);
  if (idx !== -1) {
    queue[idx]!.status = 'post_ready';
    writeProductQueue(queue);
  }

  console.log(`[content-manager] ✓ Posting package ready: ${product.productName.slice(0, 50)}`);
  return item;
}

export function markAsPosted(productId: string, tiktokVideoUrl: string): void {
  const videoQueue = readVideoQueue();
  const item = videoQueue.find((v) => v.productId === productId);
  if (!item) {
    console.error(`[content-manager] Product ${productId} not found in video queue`);
    return;
  }

  // Add to posted log
  const posted = readPosted();
  const entry: PostedVideo = {
    productId: item.productId,
    productName: item.productName,
    postedAt: new Date().toISOString(),
    tiktokVideoUrl,
    caption: item.caption,
    performance: {
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      clicks: 0,
      conversions: 0,
      commissionEarned: 0,
    },
  };
  posted.push(entry);
  writePosted(posted);

  // Remove from video queue
  const updated = videoQueue.filter((v) => v.productId !== productId);
  writeVideoQueue(updated);

  // Update product status
  const queue = readProductQueue();
  const idx = queue.findIndex((p) => p.tiktokShopId === productId);
  if (idx !== -1) {
    queue[idx]!.status = 'posted';
    writeProductQueue(queue);
  }

  console.log(`[content-manager] ✓ Marked as posted: ${item.productName.slice(0, 50)}`);
}

export function getDailyBriefing(): string {
  const config = loadConfig();
  const videoQueue = readVideoQueue();
  const postsThisWeek = getPostsThisWeek();
  const remaining = config.channel.maxVideosPerWeek - postsThisWeek.length;

  const lines: string[] = [
    '--- Daily Briefing ---',
    `Videos ready to post: ${videoQueue.length}`,
    `Posted this week: ${postsThisWeek.length}/${config.channel.maxVideosPerWeek}`,
    // Clamped because the count can exceed the cap (it is enforced at packaging,
    // not at posting) and there is no such thing as a negative slot. The line
    // above already shows the overage, so nothing is hidden by the clamp.
    `Remaining slots: ${Math.max(0, remaining)}`,
  ];

  if (videoQueue.length > 0) {
    const next = videoQueue[0]!;
    lines.push(`Next up: ${next.productName.slice(0, 50)}`);
    lines.push(`Suggested time: ${new Date(next.suggestedPostTime).toLocaleString()}`);
  }

  if (remaining <= 0) {
    const frees = nextSlotFreesAt(postsThisWeek, config.channel.maxVideosPerWeek);
    if (frees) {
      lines.push(`Next slot frees: ${frees.toLocaleString()}`);
    }
  }

  return lines.join('\n');
}
