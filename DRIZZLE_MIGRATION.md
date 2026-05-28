# Drizzle Migration Briefing

**Branch:** `feat/drizzle-migration`  
**Repo:** `arr-stasharr-portal` (fork of `enymawse/stasharr-portal`)  
**Status:** Ready to begin — branch created, no code changed yet

---

## Why We're Doing This

stasharr-portal shows ~400 MiB/hr RSS growth on native arm64. Root cause is **Prisma's
Wasm query engine accumulating an internal plan cache** as sync cycles process thousands
of scenes with unique performer/tag arrays. The Wasm engine allocates linear memory
outside V8's heap (invisible to `process.memoryUsage()`), so it grows without bound
and only shows in `docker stats` RSS.

Drizzle ORM has no Wasm engine — it generates SQL directly in the JS runtime. Replacing
Prisma with Drizzle eliminates the entire leak class. Expected outcome: flat RSS after
warmup plateau (~400–700 MiB stable vs current unbounded growth).

**Secondary benefit:** Upstream issue #23 (`DriverAdapterError: bind message has 39814
parameter formats`) is also a Prisma adapter bug. Drizzle fixes that too.

**Key fact:** `pg` is already a direct dependency at v8.20.0. No new driver needed.

---

## Repo State

- `main` — mirrored to upstream (`enymawse/stasharr-portal`) including their own
  memory fixes (#18/#19/#21, which added fetch timeouts but didn't address Prisma Wasm)
- `fixes/prisma-wasm-bypass` — our earlier branch that bypassed Prisma hot paths with
  raw `pool.query()` calls. **This branch is now obsolete** — Drizzle replaces all of it
- `feat/drizzle-migration` — current branch, start here

Do **not** merge or cherry-pick from `fixes/prisma-wasm-bypass`. The Drizzle migration
supersedes all of it.

---

## Codebase Facts (from pre-migration analysis)

### Package versions
- `@prisma/client`, `prisma`, `@prisma/adapter-pg`: `^7.4.2`
- `pg`: `^8.20.0` ✅ already present
- `@types/pg`: `^8.18.0` (devDep in sp-api)
- No Drizzle packages yet

### Prisma usage scope
- **13 service files** use `this.prisma.*`
- **~100 Prisma client calls** total across the codebase
- **15 `$transaction()` calls** — all batch-array style (NOT interactive transactions)
- **10 `*.spec.ts` files** with hand-rolled in-memory Prisma mocks
- **8 non-service files** import enums from `@prisma/client`
- **No** Prisma middleware (`$use`), no event hooks (`$on`), no nested writes

### The two `$queryRaw` calls (library.service.ts)
Both become `db.execute(sql\`...\`)` in Drizzle:

1. **Tag search** — complex, keep as raw SQL:
   ```sql
   SELECT DISTINCT tag.tag_id AS id, tag.tag_name AS name
   FROM "LibrarySceneIndex"
   CROSS JOIN LATERAL unnest("tagIds", "tagNames") AS tag(tag_id, tag_name)
   WHERE library_scene_tag_names_search_text("tagNames") ILIKE ${`%${q}%`}
     AND tag.tag_name ILIKE ${`%${q}%`}
   ORDER BY name ASC LIMIT 25
   ```

2. **Studio search** — simple, can use Drizzle query builder or keep as raw SQL

### Type inference pattern (library-scene-query.service.ts)
Prisma's `GetPayload` pattern must be replaced:
```typescript
// Prisma (remove)
const sel = Prisma.validator<Prisma.LibrarySceneIndexSelect>()({ stashSceneId: true, ... });
type LibrarySceneListRow = Prisma.LibrarySceneIndexGetPayload<{ select: typeof sel }>;

// Drizzle replacement
const librarySceneListSelect = { stashSceneId: librarySceneIndex.stashSceneId, ... };
type LibrarySceneListRow = typeof librarySceneListSelect & { [K in keyof typeof librarySceneListSelect]: unknown };
// Or simpler: define explicit interface manually
```

### Schema Postgres-specific features (need care in Drizzle schema)
- **Array columns** on `LibrarySceneIndex`: `performerIds`, `tagIds`, `performerNames`,
  `tagNames`, `linkedCatalogRefs` — use `.array()` in Drizzle
- **GIN indexes** with trigram ops on title/description/studioName — already in raw
  migration SQL; define as custom SQL in Drizzle migration, not in schema.ts
- **Custom PG function** `library_scene_tag_names_search_text()` — already in a raw
  migration file; keep it, Drizzle will not touch it
- **12 enums** — define with `pgEnum()` in schema.ts and re-export from there
- **`Json` column** on `IntegrationConfig.config` — use `json('config')` in Drizzle;
  Prisma's `Prisma.JsonNull` becomes plain `null`

---

## Step-by-Step Plan

### Step 1 — Install Drizzle, introspect schema

```bash
pnpm add drizzle-orm
pnpm add -D drizzle-kit
```

Run `drizzle-kit introspect` against the live DB to generate the initial
`apps/sp-api/src/db/schema.ts`, then clean it up:
- Add proper enum names matching the Prisma schema
- Ensure array columns use `.array().default([])`
- Remove GIN index definitions from schema.ts (they live in raw migration SQL)
- Export all enums so services can import from `~/db/schema`

Create `drizzle.config.ts` at repo root.

### Step 2 — Replace PrismaService → DrizzleService

Delete: `apps/sp-api/src/prisma/`

Create: `apps/sp-api/src/db/db.service.ts`
```typescript
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // match the pool sizing that was in PrismaPg
  });
  readonly db: NodePgDatabase<typeof schema> = drizzle(this.pool, { schema });

  async onModuleDestroy() {
    await this.pool.end();
  }
}
```

Create: `apps/sp-api/src/db/db.module.ts` — export DbService as global module.

Update `app.module.ts` — replace `PrismaModule` with `DbModule`.

### Step 3 — Migrations strategy

The existing Prisma migrations represent the current DB state. Drizzle takes over from
here. To establish the baseline:

1. Run `drizzle-kit generate` — Drizzle will diff its schema against the DB and produce
   a baseline migration (should be empty if introspect was accurate)
2. Keep `prisma/` directory until all services are ported, then delete it in a
   cleanup commit (also remove `prisma migrate deploy` from `start-app.sh`)
3. In `start-app.sh`, replace `prisma migrate deploy` with `drizzle-kit migrate`
   (or use Drizzle's programmatic migration at app startup)

### Step 4 — Port services (low → high complexity)

**Port in this order:**

1. `health/health.controller.ts` — 1 query: `db.execute(sql\`SELECT 1\`)`
2. `runtime-health/runtime-health.service.ts` — 7 calls, all simple CRUD
3. `setup/setup.service.ts` — reads IntegrationConfig, small
4. `integrations/integrations.service.ts` — 18 calls; watch the batch upsert
   transactions (updateMany + upsert in one `$transaction`)
5. `auth/auth.service.ts` — 16 calls; the password-change `$transaction([update, update, deleteMany])` is the trickiest
6. `home/home.service.ts` — 14 calls, HomeRail CRUD
7. `library/library-scene-query.service.ts` — resolve the GetPayload type pattern
8. `library/library.service.ts` — 2 `$queryRaw` → `db.execute(sql\`...\`)`
9. `scenes/`, `studios/`, `performers/`, `requests/`, `acquisition/` — mostly reads
10. `indexing/indexing.service.ts` — last; 2762 lines, most complex

**For each file:** update the constructor injection (`PrismaService` → `DbService`),
replace all `this.prisma.*` calls, update the module's `imports`/`providers`.

### Step 5 — Transaction pattern

All `$transaction(array)` → Drizzle transaction callback:

```typescript
// Before (Prisma batch array)
await this.prisma.$transaction([
  this.prisma.sceneIndex.upsert({ where: ..., create: data, update: data }),
  this.prisma.sceneIndexSummary.update({ where: ..., data: delta }),
]);

// After (Drizzle)
await this.db.transaction(async (tx) => {
  await tx.insert(sceneIndex).values(data)
    .onConflictDoUpdate({ target: sceneIndex.stashId, set: data });
  await tx.update(sceneIndexSummary)
    .set(delta)
    .where(eq(sceneIndexSummary.key, SCENE_INDEX_SUMMARY_KEY));
});
```

The deadlock retry loop in `indexing.service.ts` wraps `$transaction` — keep the retry
wrapper, just change the inner call shape.

### Step 6 — Update test mocks (10 spec files)

Each spec file has a hand-rolled in-memory Prisma mock. Replace with a mock that
targets the Drizzle `db` object. The pattern is the same (in-memory arrays, jest.fn()),
just targeting different method names.

---

## Tricky Spots

| Issue | Location | How to handle |
|-------|----------|---------------|
| `Prisma.JsonNull` | `integrations.service.ts` | Replace with plain `null` |
| `Prisma.validator` + `GetPayload` | `library-scene-query.service.ts` | Column selection object + explicit type |
| `Prisma.SceneIndexWhereInput` as param type | `indexing.service.ts` | Replace with Drizzle `SQL` type or explicit interface |
| Enum imports from `@prisma/client` in 8 files | Various | Import from `~/db/schema` instead |
| `prisma migrate deploy` in `start-app.sh` | `infrastructure/docker/start-app.sh` | Replace with Drizzle migrate |
| `prisma generate` in Dockerfile | `Dockerfile` | Remove — Drizzle needs no codegen step |

---

## Verification

1. `pnpm build` — must compile cleanly
2. `pnpm test` — all spec files must pass
3. Build Docker image (native arm64, no `platform:` override):
   ```bash
   cd /Users/dep/Workspaces/UnixLike/media-manager-hive
   docker compose -f docker-compose.yml -f docker-compose.dev.yml build stasharr-portal
   docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d stasharr-portal
   ```
4. Confirm migrations apply on first start (check container logs)
5. Smoke test: login, browse library, trigger manual sync, confirm scene status updates
6. Monitor RSS via watcher log:
   ```
   tail -f ~/Library/Logs/rss-watch/media-manager-hive-stasharr-portal.log
   ```
   Expected: RSS plateaus at ~400–700 MiB and holds flat across multiple hours.
   Current (Prisma): ~400 MiB/hr linear growth.

---

## Files Changed Summary

**Deleted:** `apps/sp-api/src/prisma/` (entire directory)

**New files:**
- `apps/sp-api/src/db/schema.ts`
- `apps/sp-api/src/db/db.service.ts`
- `apps/sp-api/src/db/db.module.ts`
- `drizzle.config.ts`
- `drizzle/` (migration directory, generated)

**Modified:**
- `package.json` (root) — add drizzle-orm, drizzle-kit; remove prisma packages
- `apps/sp-api/package.json` — update deps
- `app.module.ts` — PrismaModule → DbModule
- `infrastructure/docker/start-app.sh` — prisma migrate deploy → drizzle migrate
- `Dockerfile` — remove `prisma generate` step
- 13 service files (see Step 4 order above)
- 10 `*.spec.ts` files (test mocks)
- ~8 files importing enums from `@prisma/client`
