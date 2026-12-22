// cpu: local ffmpeg work. net: vendor API calls (image, video, voice). llm: Claude calls.
export const JOB_LANES = ['cpu', 'net', 'llm'] as const;
export type JobLane = (typeof JOB_LANES)[number];

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'parked'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

// Each pipeline stage adds its kinds as it lands. A runner only claims kinds it has a handler
// for, so a kind can be enqueued before its handler exists; it waits in the queue.
export const JOB_KINDS = [
  'growth.script',
  'growth.assemble',
  'test.noop',
  'test.sleep',
  'test.fail',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export interface EnqueueRequest {
  kind: JobKind;
  lane: JobLane;
  payload: JsonObject;
  videoId?: string;
  /** While a job with this key is still queued, enqueueing again pushes its runAfter instead. */
  dedupeKey?: string;
  /** Delay before the job may run. With dedupeKey this is the debounce window. */
  delayMs?: number;
  maxAttempts?: number;
}

export interface ClaimedJob {
  id: number;
  kind: JobKind;
  lane: JobLane;
  videoId: string | null;
  payload: JsonObject;
  attempts: number;
  maxAttempts: number;
}
