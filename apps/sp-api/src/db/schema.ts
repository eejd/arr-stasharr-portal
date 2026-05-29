import {
  boolean,
  index,
  integer,
  json,
  pgEnum,
  pgTable,
  text,
  timestamp,
  varchar,
} from 'drizzle-orm/pg-core';

// ── Enums ────────────────────────────────────────────────────────────────────

export const requestStatusEnum = pgEnum('RequestStatus', [
  'REQUESTED',
  'PROCESSING',
  'AVAILABLE',
  'FAILED',
]);

export const sceneLifecycleEnum = pgEnum('SceneLifecycle', [
  'NOT_REQUESTED',
  'REQUESTED',
  'DOWNLOADING',
  'IMPORT_PENDING',
  'AVAILABLE',
  'FAILED',
]);

export const syncJobStatusEnum = pgEnum('SyncJobStatus', [
  'IDLE',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
]);

export const metadataHydrationStateEnum = pgEnum('MetadataHydrationState', [
  'PENDING',
  'HYDRATED',
  'FAILED_RETRYABLE',
]);

export const homeRailKeyEnum = pgEnum('HomeRailKey', [
  'FAVORITE_STUDIOS',
  'FAVORITE_PERFORMERS',
  'RECENTLY_ADDED_LIBRARY',
]);

export const homeRailKindEnum = pgEnum('HomeRailKind', ['BUILTIN', 'CUSTOM']);

export const homeRailSourceEnum = pgEnum('HomeRailSource', [
  'STASHDB',
  'STASH',
  'HYBRID',
]);

export const homeRailContentTypeEnum = pgEnum('HomeRailContentType', [
  'SCENES',
]);

export const integrationTypeEnum = pgEnum('IntegrationType', [
  'STASHDB',
  'FANSDB',
  'STASH',
  'WHISPARR',
]);

export const integrationStatusEnum = pgEnum('IntegrationStatus', [
  'NOT_CONFIGURED',
  'CONFIGURED',
  'ERROR',
]);

export const runtimeHealthServiceKeyEnum = pgEnum('RuntimeHealthServiceKey', [
  'CATALOG',
  'STASH',
  'WHISPARR',
]);

export const runtimeHealthStatusEnum = pgEnum('RuntimeHealthStatus', [
  'HEALTHY',
  'DEGRADED',
]);

// ── Tables ───────────────────────────────────────────────────────────────────

export const request = pgTable('Request', {
  id: text('id').primaryKey(),
  stashId: text('stashId').notNull().unique(),
  status: requestStatusEnum('status').notNull().default('REQUESTED'),
  createdAt: timestamp('createdAt', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
});

export const adminUser = pgTable('AdminUser', {
  id: text('id').primaryKey(),
  singletonKey: integer('singletonKey').notNull().unique().default(1),
  username: text('username').notNull(),
  normalizedUsername: text('normalizedUsername').notNull().unique(),
  passwordHash: text('passwordHash').notNull(),
  sessionVersion: integer('sessionVersion').notNull().default(1),
  createdAt: timestamp('createdAt', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
});

export const adminSession = pgTable(
  'AdminSession',
  {
    id: text('id').primaryKey(),
    userId: text('userId')
      .notNull()
      .references(() => adminUser.id, { onDelete: 'cascade' }),
    sessionVersion: integer('sessionVersion').notNull(),
    expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('lastSeenAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (t) => [index('AdminSession_expiresAt_idx').on(t.expiresAt)],
);

export const sceneIndex = pgTable(
  'SceneIndex',
  {
    stashId: text('stashId').primaryKey(),
    requestStatus: requestStatusEnum('requestStatus'),
    requestUpdatedAt: timestamp('requestUpdatedAt', { withTimezone: true }),
    title: text('title'),
    description: text('description'),
    imageUrl: text('imageUrl'),
    studioId: text('studioId'),
    studioName: text('studioName'),
    studioImageUrl: text('studioImageUrl'),
    releaseDate: text('releaseDate'),
    duration: integer('duration'),
    whisparrMovieId: integer('whisparrMovieId'),
    whisparrHasFile: boolean('whisparrHasFile'),
    whisparrQueuePosition: integer('whisparrQueuePosition'),
    whisparrQueueStatus: text('whisparrQueueStatus'),
    whisparrQueueState: text('whisparrQueueState'),
    whisparrErrorMessage: text('whisparrErrorMessage'),
    stashAvailable: boolean('stashAvailable'),
    computedLifecycle: sceneLifecycleEnum('computedLifecycle')
      .notNull()
      .default('NOT_REQUESTED'),
    lifecycleSortOrder: integer('lifecycleSortOrder').notNull().default(999),
    metadataHydrationState: metadataHydrationStateEnum('metadataHydrationState')
      .notNull()
      .default('PENDING'),
    metadataLastSyncedAt: timestamp('metadataLastSyncedAt', {
      withTimezone: true,
    }),
    metadataRetryAfterAt: timestamp('metadataRetryAfterAt', {
      withTimezone: true,
    }),
    whisparrLastSyncedAt: timestamp('whisparrLastSyncedAt', {
      withTimezone: true,
    }),
    stashLastSyncedAt: timestamp('stashLastSyncedAt', { withTimezone: true }),
    lastSyncedAt: timestamp('lastSyncedAt', { withTimezone: true }),
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('SceneIndex_lifecycle_idx').on(
      t.computedLifecycle,
      t.lifecycleSortOrder,
      t.whisparrQueuePosition,
      t.requestUpdatedAt,
    ),
    index('SceneIndex_requestUpdatedAt_idx').on(t.requestUpdatedAt),
    index('SceneIndex_whisparrMovieId_idx').on(t.whisparrMovieId),
    index('SceneIndex_metadataLastSyncedAt_idx').on(t.metadataLastSyncedAt),
    index('SceneIndex_whisparrLastSyncedAt_idx').on(t.whisparrLastSyncedAt),
    index('SceneIndex_stashLastSyncedAt_idx').on(t.stashLastSyncedAt),
    index('SceneIndex_lastSyncedAt_idx').on(t.lastSyncedAt),
  ],
);

export const syncState = pgTable('SyncState', {
  jobName: text('jobName').primaryKey(),
  status: syncJobStatusEnum('status').notNull().default('IDLE'),
  startedAt: timestamp('startedAt', { withTimezone: true }),
  finishedAt: timestamp('finishedAt', { withTimezone: true }),
  leaseUntil: timestamp('leaseUntil', { withTimezone: true }),
  cursor: text('cursor'),
  lastError: text('lastError'),
  lastSuccessAt: timestamp('lastSuccessAt', { withTimezone: true }),
  lastDurationMs: integer('lastDurationMs'),
  lastProcessedCount: integer('lastProcessedCount'),
  lastUpdatedCount: integer('lastUpdatedCount'),
  lastRunReason: text('lastRunReason'),
  createdAt: timestamp('createdAt', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
});

export const sceneIndexSummary = pgTable('SceneIndexSummary', {
  key: text('key').primaryKey(),
  indexedScenes: integer('indexedScenes').notNull().default(0),
  acquisitionTrackedScenes: integer('acquisitionTrackedScenes')
    .notNull()
    .default(0),
  requestedCount: integer('requestedCount').notNull().default(0),
  downloadingCount: integer('downloadingCount').notNull().default(0),
  importPendingCount: integer('importPendingCount').notNull().default(0),
  failedCount: integer('failedCount').notNull().default(0),
  metadataPendingCount: integer('metadataPendingCount').notNull().default(0),
  metadataRetryableCount: integer('metadataRetryableCount').notNull().default(0),
  lastIndexWriteAt: timestamp('lastIndexWriteAt', { withTimezone: true }),
  createdAt: timestamp('createdAt', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
});

export const librarySceneIndex = pgTable(
  'LibrarySceneIndex',
  {
    stashSceneId: text('stashSceneId').primaryKey(),
    linkedStashId: text('linkedStashId'),
    linkedCatalogRefs: text('linkedCatalogRefs').array().notNull().default([]),
    title: text('title').notNull(),
    description: text('description'),
    imageUrl: text('imageUrl'),
    studioId: text('studioId'),
    studioName: text('studioName'),
    studioImageUrl: text('studioImageUrl'),
    performerIds: text('performerIds').array().notNull().default([]),
    performerNames: text('performerNames').array().notNull().default([]),
    tagIds: text('tagIds').array().notNull().default([]),
    tagNames: text('tagNames').array().notNull().default([]),
    releaseDate: text('releaseDate'),
    duration: integer('duration'),
    viewUrl: text('viewUrl').notNull(),
    localCreatedAt: timestamp('localCreatedAt', { withTimezone: true }),
    localUpdatedAt: timestamp('localUpdatedAt', { withTimezone: true }),
    hasFavoritePerformer: boolean('hasFavoritePerformer').notNull().default(false),
    favoriteStudio: boolean('favoriteStudio').notNull().default(false),
    hasFavoriteTag: boolean('hasFavoriteTag').notNull().default(false),
    lastSyncedAt: timestamp('lastSyncedAt', { withTimezone: true }).notNull(),
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('LibrarySceneIndex_linkedStashId_idx').on(t.linkedStashId),
    index('LibrarySceneIndex_studioId_idx').on(t.studioId),
    index('LibrarySceneIndex_studioName_idx').on(t.studioName),
    index('LibrarySceneIndex_title_idx').on(t.title),
    index('LibrarySceneIndex_releaseDate_idx').on(t.releaseDate),
    index('LibrarySceneIndex_localCreatedAt_idx').on(t.localCreatedAt),
    index('LibrarySceneIndex_localUpdatedAt_idx').on(t.localUpdatedAt),
    index('LibrarySceneIndex_lastSyncedAt_idx').on(t.lastSyncedAt),
    // GIN indexes are defined in raw migration SQL, not here
  ],
);

export const homeRail = pgTable(
  'HomeRail',
  {
    id: text('id').primaryKey(),
    key: homeRailKeyEnum('key').unique(),
    kind: homeRailKindEnum('kind').notNull(),
    source: homeRailSourceEnum('source').notNull(),
    contentType: homeRailContentTypeEnum('contentType').notNull(),
    title: text('title').notNull(),
    subtitle: text('subtitle'),
    enabled: boolean('enabled').notNull().default(true),
    sortOrder: integer('sortOrder').notNull(),
    config: json('config'),
    createdAt: timestamp('createdAt', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  },
  (t) => [index('HomeRail_sortOrder_idx').on(t.sortOrder)],
);

export const integrationConfig = pgTable('IntegrationConfig', {
  id: text('id').primaryKey(),
  type: integrationTypeEnum('type').notNull().unique(),
  enabled: boolean('enabled').notNull().default(true),
  status: integrationStatusEnum('status').notNull().default('NOT_CONFIGURED'),
  name: text('name'),
  baseUrl: text('baseUrl'),
  apiKey: text('apiKey'),
  config: json('config'),
  lastHealthyAt: timestamp('lastHealthyAt', { withTimezone: true }),
  lastErrorAt: timestamp('lastErrorAt', { withTimezone: true }),
  lastErrorMessage: text('lastErrorMessage'),
  createdAt: timestamp('createdAt', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
});

export const runtimeIntegrationHealth = pgTable('RuntimeIntegrationHealth', {
  service: runtimeHealthServiceKeyEnum('service').primaryKey(),
  status: runtimeHealthStatusEnum('status').notNull().default('HEALTHY'),
  consecutiveFailures: integer('consecutiveFailures').notNull().default(0),
  lastHealthyAt: timestamp('lastHealthyAt', { withTimezone: true }),
  lastFailureAt: timestamp('lastFailureAt', { withTimezone: true }),
  lastErrorMessage: text('lastErrorMessage'),
  degradedAt: timestamp('degradedAt', { withTimezone: true }),
  createdAt: timestamp('createdAt', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
});

// ── Enum value types ─────────────────────────────────────────────────────────

export type RequestStatus = (typeof requestStatusEnum.enumValues)[number];
export type SceneLifecycle = (typeof sceneLifecycleEnum.enumValues)[number];
export type SyncJobStatus = (typeof syncJobStatusEnum.enumValues)[number];
export type MetadataHydrationState =
  (typeof metadataHydrationStateEnum.enumValues)[number];
export type HomeRailKey = (typeof homeRailKeyEnum.enumValues)[number];
export type HomeRailKind = (typeof homeRailKindEnum.enumValues)[number];
export type HomeRailSource = (typeof homeRailSourceEnum.enumValues)[number];
export type HomeRailContentType =
  (typeof homeRailContentTypeEnum.enumValues)[number];
export type IntegrationType = (typeof integrationTypeEnum.enumValues)[number];
export type IntegrationStatus =
  (typeof integrationStatusEnum.enumValues)[number];
export type RuntimeHealthServiceKey =
  (typeof runtimeHealthServiceKeyEnum.enumValues)[number];
export type RuntimeHealthStatus =
  (typeof runtimeHealthStatusEnum.enumValues)[number];

// ── Enum value namespaces (replaces Prisma enum objects) ─────────────────────
// TypeScript allows a type and a value with the same name — services use
// IntegrationType.WHISPARR as a value and IntegrationType as a type unchanged.

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const RequestStatus = {
  REQUESTED: 'REQUESTED', PROCESSING: 'PROCESSING', AVAILABLE: 'AVAILABLE', FAILED: 'FAILED',
} as const satisfies Record<RequestStatus, RequestStatus>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const SceneLifecycle = {
  NOT_REQUESTED: 'NOT_REQUESTED', REQUESTED: 'REQUESTED', DOWNLOADING: 'DOWNLOADING',
  IMPORT_PENDING: 'IMPORT_PENDING', AVAILABLE: 'AVAILABLE', FAILED: 'FAILED',
} as const satisfies Record<SceneLifecycle, SceneLifecycle>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const SyncJobStatus = {
  IDLE: 'IDLE', RUNNING: 'RUNNING', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED',
} as const satisfies Record<SyncJobStatus, SyncJobStatus>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const MetadataHydrationState = {
  PENDING: 'PENDING', HYDRATED: 'HYDRATED', FAILED_RETRYABLE: 'FAILED_RETRYABLE',
} as const satisfies Record<MetadataHydrationState, MetadataHydrationState>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const HomeRailKey = {
  FAVORITE_STUDIOS: 'FAVORITE_STUDIOS', FAVORITE_PERFORMERS: 'FAVORITE_PERFORMERS',
  RECENTLY_ADDED_LIBRARY: 'RECENTLY_ADDED_LIBRARY',
} as const satisfies Record<HomeRailKey, HomeRailKey>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const HomeRailKind = {
  BUILTIN: 'BUILTIN', CUSTOM: 'CUSTOM',
} as const satisfies Record<HomeRailKind, HomeRailKind>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const HomeRailSource = {
  STASHDB: 'STASHDB', STASH: 'STASH', HYBRID: 'HYBRID',
} as const satisfies Record<HomeRailSource, HomeRailSource>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const HomeRailContentType = {
  SCENES: 'SCENES',
} as const satisfies Record<HomeRailContentType, HomeRailContentType>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const IntegrationType = {
  STASHDB: 'STASHDB', FANSDB: 'FANSDB', STASH: 'STASH', WHISPARR: 'WHISPARR',
} as const satisfies Record<IntegrationType, IntegrationType>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const IntegrationStatus = {
  NOT_CONFIGURED: 'NOT_CONFIGURED', CONFIGURED: 'CONFIGURED', ERROR: 'ERROR',
} as const satisfies Record<IntegrationStatus, IntegrationStatus>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const RuntimeHealthServiceKey = {
  CATALOG: 'CATALOG', STASH: 'STASH', WHISPARR: 'WHISPARR',
} as const satisfies Record<RuntimeHealthServiceKey, RuntimeHealthServiceKey>;

// eslint-disable-next-line @typescript-eslint/no-redeclare
export const RuntimeHealthStatus = {
  HEALTHY: 'HEALTHY', DEGRADED: 'DEGRADED',
} as const satisfies Record<RuntimeHealthStatus, RuntimeHealthStatus>;

// ── Row type aliases ──────────────────────────────────────────────────────────
export type SceneIndex = typeof sceneIndex.$inferSelect;
export type IntegrationConfig = typeof integrationConfig.$inferSelect;
export type HomeRail = typeof homeRail.$inferSelect;
export type SceneIndexSummaryRow = typeof sceneIndexSummary.$inferSelect;
