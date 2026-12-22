import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { configSchema, type Config } from './schema.js';

export type { Config } from './schema.js';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_CONFIG_PATH = path.join(REPO_ROOT, 'config.json');

/** Bare executable names stay as-is so they resolve on PATH; anything with a separator is a path. */
function toNativeBin(p: string): string {
  return p.includes('/') || p.includes('\\') ? path.resolve(REPO_ROOT, p) : p;
}

function normalize(config: Config): Config {
  const paths = Object.fromEntries(
    Object.entries(config.paths).map(([k, v]) => [k, path.resolve(REPO_ROOT, v)]),
  ) as Config['paths'];
  return {
    ...config,
    paths,
    bin: { ffmpeg: toNativeBin(config.bin.ffmpeg), ffprobe: toNativeBin(config.bin.ffprobe) },
  };
}

/** Parse JSON text from `file` against `schema`, with every issue listed by path. */
export function parseJsonFile<S extends z.ZodType>(file: string, schema: S): z.infer<S> {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConfigError(`cannot read ${file}: ${(err as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`${file} is not valid JSON: ${(err as Error).message}`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new ConfigError(`${file} is invalid:\n${issues}`);
  }
  return result.data;
}

export function loadConfig(configPath: string = DEFAULT_CONFIG_PATH): Config {
  return normalize(parseJsonFile(configPath, configSchema));
}
