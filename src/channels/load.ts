import { readdirSync } from 'node:fs';
import path from 'node:path';
import { ConfigError, parseJsonFile, type Config } from '../config/load.js';
import { channelSchema, type Channel } from './schema.js';

export type { Channel } from './schema.js';

/** Every channels/*.json, validated. The file name must match the slug. */
export function loadChannels(config: Config, dir: string = config.paths.channels): Channel[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map((f) => {
    const channel = parseJsonFile(path.join(dir, f), channelSchema);
    if (`${channel.slug}.json` !== f) {
      throw new ConfigError(`${f}: slug '${channel.slug}' does not match the file name`);
    }
    return channel;
  });
}
