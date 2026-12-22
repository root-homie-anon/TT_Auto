import { z } from 'zod';

// What the pipeline stages hand to each other, stored as Json on Video and validated on the way out.

/** Stage 2 output for growth mode: one pause-lottery episode. */
export const growthConceptSchema = z.strictObject({
  mode: z.literal('growth'),
  format: z.string().min(1),
  /** Numbered per format: follows are earned by the series, never asked for. */
  episode: z.number().int().positive(),
  prompt: z.string().min(1),
  /** The order the items flash past; pausing decides which one the viewer gets. */
  items: z.array(z.string().min(1)).min(4),
});
export type GrowthConcept = z.infer<typeof growthConceptSchema>;

/** Stage 3 output. */
export const scriptSchema = z.strictObject({
  voiceover: z.string(),
  onScreen: z.array(z.string().min(1)).min(1),
  caption: z.string().min(1),
  hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]+$/u)),
});
export type Script = z.infer<typeof scriptSchema>;
