import { defineConfig } from 'prisma/config';
import { loadConfig } from './src/config/load.js';
import { databaseUrl } from './src/db/url.js';

// config.json is the single source of truth for where the database lives.
const config = loadConfig();

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: databaseUrl(config) },
});
