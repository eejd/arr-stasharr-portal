import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './apps/sp-api/src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
