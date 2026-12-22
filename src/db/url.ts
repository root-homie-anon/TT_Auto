import path from 'node:path';
import type { Config } from '../config/load.js';

// Kept free of the generated client so prisma.config.ts can import it before `prisma generate`.

export function dbPath(config: Config): string {
  return path.join(config.paths.state, 'engine.db');
}

/** SQLite URL with forward slashes; `file:D:/…` is accepted by both Prisma and better-sqlite3. */
export function databaseUrl(config: Config): string {
  return `file:${dbPath(config).replaceAll('\\', '/')}`;
}
