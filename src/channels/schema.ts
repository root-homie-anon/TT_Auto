import { z } from 'zod';

// One file per channel in channels/. Everything that differs between channels lives here, so the
// pipeline stays channel-agnostic and a channel can be extracted for another owner later.

export const CONTENT_MODES = ['growth', 'showcase', 'avatar'] as const;
export type ContentMode = (typeof CONTENT_MODES)[number];

export const SHOWCASE_FORMATS = [
  'comparison',
  'use-case',
  'spec-breakdown',
  'three-things',
  'problem-product',
] as const;

const growthFormat = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** The on-screen prompt, e.g. "Power is out for 72 hours. Pause to see the one item you get." */
  prompt: z.string().min(1),
  /** Generic niche category items cycled in the pause-lottery (never specific listings). */
  items: z.array(z.string().min(1)).min(4),
});

export const channelSchema = z.strictObject({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  niche: z.string().min(1),
  /** Rollout order from the design doc; a channel is built only once its phase lands. */
  rollout: z.number().int().positive(),
  enabled: z.boolean(),
  /** The TikTok handle, for the owner's reference in hand-off packages; never used to log in. */
  tiktokHandle: z.string(),
  modes: z.array(z.enum(CONTENT_MODES)).min(1),
  growth: z.strictObject({ formats: z.array(growthFormat) }),
  showcase: z.strictObject({ formats: z.array(z.enum(SHOWCASE_FORMATS)) }),
  claims: z.strictObject({
    /** Wellness: only facts printed on the product label (ingredients, serving, format). */
    labelFactsOnly: z.boolean(),
    /** Extra phrases the compliance gate rejects for this channel, on top of the global list. */
    bannedPhrases: z.array(z.string()),
  }),
  listing: z.strictObject({
    minPhotos: z.number().int().nonnegative(),
    preferSellerVideo: z.boolean(),
    requireMultiAngle: z.boolean(),
  }),
});

export type Channel = z.infer<typeof channelSchema>;
