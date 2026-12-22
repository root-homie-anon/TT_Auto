import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Config } from '../config/load.js';
import { dbPath } from './url.js';

export type Db = PrismaClient;

const BUSY_TIMEOUT_MS = 5000;

/**
 * Open the database. Every process goes through here so the pragmas are always applied: WAL for
 * concurrent readers, a busy timeout so writers queue instead of failing, and enforced foreign keys.
 */
export async function openDb(config: Config, dbFile: string = dbPath(config)): Promise<Db> {
  const adapter = new PrismaBetterSqlite3({ url: dbFile, timeout: BUSY_TIMEOUT_MS });
  const db = new PrismaClient({ adapter });
  await db.$queryRawUnsafe('PRAGMA journal_mode = WAL');
  await db.$executeRawUnsafe(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  await db.$executeRawUnsafe('PRAGMA foreign_keys = ON');
  return db;
}
