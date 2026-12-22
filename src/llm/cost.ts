import type Anthropic from '@anthropic-ai/sdk';
import type { Config } from '../config/load.js';
import type { Db } from '../db/db.js';

// Every LLM call is logged with its usage and cost, so spend can be reported per stage and video.

export interface CallIds {
  /** Pipeline stage that made the call, e.g. "concept" or "script". */
  stage: string;
  videoId?: string;
}

export function costUsd(config: Config, usage: Anthropic.Usage | null): number {
  const p = config.llm;
  const input = usage?.input_tokens ?? 0;
  const output = usage?.output_tokens ?? 0;
  const cacheRead = usage?.cache_read_input_tokens ?? 0;
  const cacheWrite = usage?.cache_creation_input_tokens ?? 0;
  return (
    (input * p.price_in_per_mtok +
      output * p.price_out_per_mtok +
      cacheRead * p.price_cache_read_per_mtok +
      cacheWrite * p.price_cache_write_per_mtok) /
    1e6
  );
}

export async function recordCall(
  db: Db,
  config: Config,
  ids: CallIds,
  usage: Anthropic.Usage | null,
  ok: boolean,
  error?: string,
): Promise<void> {
  await db.llmCall.create({
    data: {
      stage: ids.stage,
      videoId: ids.videoId ?? null,
      model: config.llm.model,
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      cacheReadTokens: usage?.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage?.cache_creation_input_tokens ?? 0,
      costUsd: costUsd(config, usage),
      ok,
      error: error ?? null,
      at: new Date(),
    },
  });
}
