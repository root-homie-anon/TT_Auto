import Database from 'better-sqlite3';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig, REPO_ROOT, type Config } from '../../src/config/load.js';
import { openDb, type Db } from '../../src/db/db.js';

export interface TempDb {
  db: Db;
  file: string;
  config: Config;
  cleanup: () => Promise<void>;
}

/** A fresh database file with every migration applied, isolated from state/engine.db. */
export async function tempDb(config: Config = loadConfig()): Promise<TempDb> {
  const dir = mkdtempSync(path.join(tmpdir(), 'engine-test-'));
  const file = path.join(dir, 'engine.db');
  const raw = new Database(file);
  const migrations = path.join(REPO_ROOT, 'prisma', 'migrations');
  for (const m of readdirSync(migrations)
    .filter((d) => !d.endsWith('.toml'))
    .sort()) {
    raw.exec(readFileSync(path.join(migrations, m, 'migration.sql'), 'utf8'));
  }
  raw.close();
  const db = await openDb(config, file);
  return {
    db,
    file,
    config,
    cleanup: async () => {
      await db.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
