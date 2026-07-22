import {
  IntegrationStatus,
  IntegrationType,
  MetadataHydrationState,
  RequestStatus,
  SyncJobStatus,
  librarySceneIndex,
  request as requestTable,
  sceneIndex as sceneIndexTable,
  sceneIndexSummary as sceneIndexSummaryTable,
  syncState as syncStateTable,
} from '../db/schema';
import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import { IntegrationsService } from '../integrations/integrations.service';
import { CatalogProviderService } from '../providers/catalog/catalog-provider.service';
import { StashAdapter } from '../providers/stash/stash.adapter';
import { StashdbAdapter } from '../providers/stashdb/stashdb.adapter';
import { WhisparrAdapter } from '../providers/whisparr/whisparr.adapter';
import { INDEXING_JOB_NAMES, IndexingService } from './indexing.service';
import { SyncStateService, type SyncState } from './sync-state.service';

type SceneIndexRow = Row;
type LibrarySceneIndexRow = Row;

function buildSceneIndexRow(
  overrides: Record<string, unknown> = {},
): SceneIndexRow {
  return {
    stashId: 'scene-1',
    requestStatus: null,
    requestUpdatedAt: null,
    title: null,
    description: null,
    imageUrl: null,
    studioId: null,
    studioName: null,
    studioImageUrl: null,
    releaseDate: null,
    duration: null,
    whisparrMovieId: null,
    whisparrHasFile: null,
    whisparrQueuePosition: null,
    whisparrQueueStatus: null,
    whisparrQueueState: null,
    whisparrErrorMessage: null,
    stashAvailable: null,
    computedLifecycle: 'NOT_REQUESTED',
    lifecycleSortOrder: 100,
    metadataHydrationState: MetadataHydrationState.PENDING,
    metadataLastSyncedAt: null,
    metadataRetryAfterAt: null,
    whisparrLastSyncedAt: null,
    stashLastSyncedAt: null,
    lastSyncedAt: null,
    createdAt: new Date('2026-03-27T00:00:00.000Z'),
    updatedAt: new Date('2026-03-27T00:00:00.000Z'),
    ...overrides,
  };
}

function matchesScalar(value: unknown, filter: unknown): boolean {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    return value === filter;
  }

  const record = filter as Record<string, unknown>;
  if (record.in && Array.isArray(record.in)) {
    return record.in.includes(value);
  }
  if (record.notIn && Array.isArray(record.notIn)) {
    return value !== null && !record.notIn.includes(value);
  }
  if (Object.prototype.hasOwnProperty.call(record, 'not')) {
    return value !== record.not;
  }
  if (Object.prototype.hasOwnProperty.call(record, 'gt')) {
    return String(value ?? '') > String(record.gt ?? '');
  }
  if (Object.prototype.hasOwnProperty.call(record, 'lte')) {
    if (value instanceof Date && record.lte instanceof Date) {
      return value.getTime() <= record.lte.getTime();
    }

    return value !== null && value !== undefined && value <= record.lte;
  }
  if (Object.prototype.hasOwnProperty.call(record, 'lt')) {
    if (value instanceof Date && record.lt instanceof Date) {
      return value.getTime() < record.lt.getTime();
    }

    return value !== null && value !== undefined && value < record.lt;
  }

  return value === filter;
}

function matchesWhere(
  row: SceneIndexRow,
  where?: Record<string, unknown>,
): boolean {
  if (!where) {
    return true;
  }

  if (Array.isArray(where.AND)) {
    const matchesAll = where.AND.every((entry) =>
      matchesWhere(row, entry as Record<string, unknown>),
    );
    if (!matchesAll) {
      return false;
    }
  }

  if (Array.isArray(where.OR)) {
    const matchesAny = where.OR.some((entry) =>
      matchesWhere(row, entry as Record<string, unknown>),
    );
    if (!matchesAny) {
      return false;
    }
  }

  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND' || key === 'OR') {
      return true;
    }

    return matchesScalar(row[key], value);
  });
}

function sortRows(
  rows: SceneIndexRow[],
  orderBy?:
    | Array<Record<string, 'asc' | 'desc'>>
    | Record<string, 'asc' | 'desc'>,
): SceneIndexRow[] {
  const clauses = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];

  return [...rows].sort((left, right) => {
    for (const clause of clauses) {
      const [field, direction] = Object.entries(clause)[0] ?? [];
      if (!field || !direction) {
        continue;
      }

      const leftValue = left[field] ?? null;
      const rightValue = right[field] ?? null;
      if (leftValue === rightValue) {
        continue;
      }

      if (leftValue === null) {
        return direction === 'asc' ? 1 : -1;
      }
      if (rightValue === null) {
        return direction === 'asc' ? -1 : 1;
      }

      const leftComparable =
        leftValue instanceof Date ? leftValue.getTime() : leftValue;
      const rightComparable =
        rightValue instanceof Date ? rightValue.getTime() : rightValue;

      if (leftComparable < rightComparable) {
        return direction === 'asc' ? -1 : 1;
      }
      if (leftComparable > rightComparable) {
        return direction === 'asc' ? 1 : -1;
      }
    }

    return 0;
  });
}

function applySelect(
  rows: SceneIndexRow[],
  select?: Record<string, boolean>,
): Array<Record<string, unknown>> {
  if (!select) {
    return rows;
  }

  return rows.map((row) => {
    const picked: Record<string, unknown> = {};
    for (const key of Object.keys(select)) {
      if (select[key]) {
        picked[key] = row[key];
      }
    }

    return picked;
  });
}

function createDbMock(config: {
  sceneIndexRows?: SceneIndexRow[];
  librarySceneIndexRows?: LibrarySceneIndexRow[];
  requestRows?: Array<{
    stashId: string;
    status: RequestStatus;
    updatedAt: Date;
  }>;
  syncStateRow?: Record<string, unknown> | null;
  syncStateRows?: Array<Record<string, unknown>>;
  sceneIndexSummaryRow?: Record<string, unknown> | null;
}) {
  const sceneIndexStore = new Map<string, SceneIndexRow>(
    (config.sceneIndexRows ?? []).map((row) => [String(row.stashId), row]),
  );
  const librarySceneIndexStore = new Map<string, LibrarySceneIndexRow>(
    (config.librarySceneIndexRows ?? []).map((row) => [
      String(row.stashSceneId),
      row,
    ]),
  );
  const requestStore = new Map<string, Row>(
    (config.requestRows ?? []).map((row) => [row.stashId, row as Row]),
  );
  const syncStateStore = new Map<string, Row>(
    (config.syncStateRows ?? []).map((row) => [String(row.jobName), row as Row]),
  );

  if (config.syncStateRow) {
    const jobName = config.syncStateRow.jobName
      ? String(config.syncStateRow.jobName)
      : INDEXING_JOB_NAMES.METADATA_BACKFILL;
    syncStateStore.set(jobName, { jobName, ...config.syncStateRow } as Row);
  }

  const sceneIndexSummaryStore = new Map<string, Row>();
  if (config.sceneIndexSummaryRow) {
    const key = config.sceneIndexSummaryRow.key
      ? String(config.sceneIndexSummaryRow.key)
      : 'GLOBAL';
    sceneIndexSummaryStore.set(key, {
      key,
      indexedScenes: 0,
      acquisitionTrackedScenes: 0,
      requestedCount: 0,
      downloadingCount: 0,
      importPendingCount: 0,
      failedCount: 0,
      metadataPendingCount: 0,
      metadataRetryableCount: 0,
      lastIndexWriteAt: null,
      createdAt: new Date('2026-03-27T00:00:00.000Z'),
      updatedAt: new Date('2026-03-27T00:00:00.000Z'),
      ...config.sceneIndexSummaryRow,
    } as Row);
  }

  const tableMap = new Map([
    [sceneIndexTable, { store: sceneIndexStore, primaryKey: (r: Row) => String(r.stashId) }],
    [librarySceneIndex, { store: librarySceneIndexStore, primaryKey: (r: Row) => String(r.stashSceneId) }],
    [requestTable, { store: requestStore, primaryKey: (r: Row) => String(r.stashId) }],
    [syncStateTable, { store: syncStateStore, primaryKey: (r: Row) => String(r.jobName) }],
    [sceneIndexSummaryTable, { store: sceneIndexSummaryStore, primaryKey: (r: Row) => String(r.key) }],
  ]);

  const db = createMockDb(tableMap);

  return {
<<<<<<< HEAD
    dbService: { db } as unknown as DbService,
=======
    prisma: {
      sceneIndex,
      librarySceneIndex,
      sceneIndexSummary,
      request,
      syncState,
      $transaction: jest.fn(
        async (
          operationsOrCallback: TransactionOperation[] | TransactionCallback,
          _options?: TransactionOptions,
        ) => {
          if (typeof operationsOrCallback === 'function') {
            return operationsOrCallback({
              sceneIndex: {
                upsert: async (args) => sceneIndex.upsert(args)(),
              },
              librarySceneIndex: {
                upsert: async (args) => librarySceneIndex.upsert(args)(),
              },
              sceneIndexSummary: {
                update: async (args) => sceneIndexSummary.update(args)(),
              },
            });
          }

          return Promise.all(
            operationsOrCallback.map((operation) =>
              typeof operation === 'function' ? operation() : operation,
            ),
          );
        },
      ),
    } as unknown as PrismaService,
>>>>>>> upstream/main
    sceneIndexStore,
    librarySceneIndexStore,
    sceneIndexSummaryStore,
  };
}

describe('IndexingService', () => {
  const findOneMock = jest.fn();
  const getMovieSnapshotMock = jest.fn();
  const getQueueSnapshotMock = jest.fn();
  const findMovieByStashIdMock = jest.fn();
  const findMovieByIdMock = jest.fn();
  const findScenesByStashIdMock = jest.fn();
  const getLocalSceneIdentityPageMock = jest.fn();
  const getLocalLibraryScenePageMock = jest.fn();
  const getSceneMetadataByIdsMock = jest.fn();
  const runWithLeaseMock = jest.fn();
  const recordSuccessMock = jest.fn();
  const listStatesMock = jest.fn<Promise<SyncState[]>, []>();

  const integrationsService = {
    findOne: findOneMock,
  } as unknown as IntegrationsService;
  const catalogProviderService = {
    getConfiguredCatalogProviderOrNull: jest.fn(),
  } as unknown as CatalogProviderService;

  const whisparrAdapter = {
    getMovieSnapshot: getMovieSnapshotMock,
    getQueueSnapshot: getQueueSnapshotMock,
    findMovieByStashId: findMovieByStashIdMock,
    findMovieById: findMovieByIdMock,
  } as unknown as WhisparrAdapter;

  const stashAdapter = {
    findScenesByStashId: findScenesByStashIdMock,
    getLocalSceneIdentityPage: getLocalSceneIdentityPageMock,
    getLocalLibraryScenePage: getLocalLibraryScenePageMock,
  } as unknown as StashAdapter;

  const stashdbAdapter = {
    getSceneMetadataByIds: getSceneMetadataByIdsMock,
  } as unknown as StashdbAdapter;

  const syncStateService = {
    runWithLease: runWithLeaseMock,
    recordSuccess: recordSuccessMock,
    listStates: listStatesMock,
  } as unknown as SyncStateService;

  const configuredWhisparrIntegration = {
    enabled: true,
    status: IntegrationStatus.CONFIGURED,
    baseUrl: 'http://whisparr.local',
    apiKey: 'wh-key',
  };

  const configuredStashIntegration = {
    enabled: true,
    status: IntegrationStatus.CONFIGURED,
    baseUrl: 'http://stash.local',
    apiKey: 'stash-key',
  };

  const configuredStashdbIntegration = {
    enabled: true,
    status: IntegrationStatus.CONFIGURED,
    baseUrl: 'http://stashdb.local',
    apiKey: 'stashdb-key',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    configuredWhisparrIntegration.baseUrl = 'http://whisparr.local';
    configuredWhisparrIntegration.apiKey = 'wh-key';
    configuredStashIntegration.baseUrl = 'http://stash.local';
    configuredStashIntegration.apiKey = 'stash-key';
    configuredStashdbIntegration.baseUrl = 'http://stashdb.local';
    configuredStashdbIntegration.apiKey = 'stashdb-key';
    listStatesMock.mockResolvedValue([]);
    runWithLeaseMock.mockImplementation(
      async (_config: unknown, handler: () => Promise<unknown>) => handler(),
    );
    findOneMock.mockImplementation((type: IntegrationType) => {
      if (type === IntegrationType.WHISPARR) {
        return configuredWhisparrIntegration;
      }

      if (type === IntegrationType.STASH) {
        return configuredStashIntegration;
      }

      throw new Error(`Unexpected integration type: ${type}`);
    });
    catalogProviderService.getConfiguredCatalogProviderOrNull = jest
      .fn()
      .mockImplementation(() =>
        Promise.resolve({
          integrationType: configuredStashdbIntegration.baseUrl.includes(
            'fansdb',
          )
            ? 'FANSDB'
            : 'STASHDB',
          providerKey: configuredStashdbIntegration.baseUrl.includes('fansdb')
            ? 'FANSDB'
            : 'STASHDB',
          label: configuredStashdbIntegration.baseUrl.includes('fansdb')
            ? 'FansDB'
            : 'StashDB',
          baseUrl: configuredStashdbIntegration.baseUrl,
          apiKey: configuredStashdbIntegration.apiKey,
        }),
      );
    getMovieSnapshotMock.mockResolvedValue([]);
    getQueueSnapshotMock.mockResolvedValue([]);
    findMovieByStashIdMock.mockResolvedValue(null);
    findMovieByIdMock.mockResolvedValue(null);
    findScenesByStashIdMock.mockResolvedValue([]);
    recordSuccessMock.mockResolvedValue(undefined);
    getLocalSceneIdentityPageMock.mockResolvedValue({
      total: 0,
      page: 1,
      perPage: 250,
      hasMore: false,
      items: [],
    });
    getLocalLibraryScenePageMock.mockResolvedValue({
      total: 0,
      page: 1,
      perPage: 100,
      hasMore: false,
      items: [],
    });
    getSceneMetadataByIdsMock.mockImplementation((stashIds: string[]) =>
      Promise.resolve(
        stashIds.map((stashId) => ({
          id: stashId,
          title: `Title ${stashId}`,
          details: `Description ${stashId}`,
          imageUrl: `http://image/${stashId}`,
          studioId: 'studio-1',
          studioName: 'Studio',
          studioImageUrl: 'http://studio/image',
          releaseDate: '2026-03-27',
          duration: 720,
        })),
      ),
    );
  });

  it('bootstraps a fresh request row into the local scene index', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      requestRows: [
        {
          stashId: 'scene-1',
          status: RequestStatus.REQUESTED,
          updatedAt: new Date('2026-03-27T00:00:00.000Z'),
        },
      ],
    });
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.bootstrapIndex('test');

    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        stashId: 'scene-1',
        requestStatus: RequestStatus.REQUESTED,
        title: 'Title scene-1',
        computedLifecycle: 'REQUESTED',
      }),
    );
    expect(getSceneMetadataByIdsMock).toHaveBeenCalledWith(
      ['scene-1'],
      expect.objectContaining({
        baseUrl: 'http://stashdb.local',
      }),
    );
  });

  it('syncs Whisparr queue state into the scene index lifecycle', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          requestStatus: RequestStatus.REQUESTED,
          whisparrMovieId: 10,
          whisparrHasFile: false,
          computedLifecycle: 'REQUESTED',
          lifecycleSortOrder: 3,
        }),
      ],
    });
    getQueueSnapshotMock.mockResolvedValue([
      {
        movieId: 10,
        status: 'downloading',
        trackedDownloadState: 'Downloading',
        trackedDownloadStatus: 'Ok',
        errorMessage: null,
      },
    ]);

    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncWhisparrQueue('test');

    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        whisparrQueueStatus: 'downloading',
        whisparrQueueState: 'Downloading',
        computedLifecycle: 'DOWNLOADING',
      }),
    );
  });

  it('syncs Whisparr movie snapshot into durable movie fields', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      requestRows: [
        {
          stashId: 'scene-1',
          status: RequestStatus.REQUESTED,
          updatedAt: new Date('2026-03-27T00:00:00.000Z'),
        },
      ],
    });
    getMovieSnapshotMock.mockResolvedValue([
      {
        movieId: 22,
        stashId: 'scene-1',
        hasFile: true,
      },
    ]);

    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncWhisparrMovies('test');

    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        whisparrMovieId: 22,
        whisparrHasFile: true,
        computedLifecycle: 'IMPORT_PENDING',
      }),
    );
    expectInteractiveTransactionsToUseIndexWriteOptions(prisma);
  });

  it('syncs the local-library projection and reconciles linked stash availability', async () => {
    const { dbService, sceneIndexStore, librarySceneIndexStore } =
      createDbMock({
        sceneIndexRows: [
          buildSceneIndexRow({
            stashId: 'scene-1',
            requestStatus: RequestStatus.REQUESTED,
            computedLifecycle: 'REQUESTED',
            lifecycleSortOrder: 3,
          }),
          buildSceneIndexRow({
            stashId: 'scene-stale',
            stashAvailable: true,
            computedLifecycle: 'AVAILABLE',
            lifecycleSortOrder: 90,
          }),
        ],
      });
    getLocalLibraryScenePageMock
      .mockResolvedValueOnce({
        total: 3,
        page: 1,
        perPage: 100,
        hasMore: true,
        items: [
          {
            id: 'local-1',
            activeCatalogSceneId: 'scene-1',
            linkedCatalogRefs: ['STASHDB|scene-1', 'FANSDB|scene-1'],
            title: 'Local Scene One',
            description: 'Already local.',
            imageUrl: 'http://stash.local/images/local-1.jpg',
            studioId: 'studio-1',
            studio: 'Archive',
            studioImageUrl: 'http://stash.local/studios/archive.jpg',
            performerIds: ['performer-1'],
            performerNames: ['Performer One'],
            tagIds: ['tag-1'],
            tagNames: ['Tag One'],
            releaseDate: '2026-03-24',
            duration: 1800,
            viewUrl: 'http://stash.local/scenes/local-1',
            createdAt: new Date('2026-03-23T00:00:00.000Z'),
            updatedAt: new Date('2026-03-24T00:00:00.000Z'),
            hasFavoritePerformer: false,
            favoriteStudio: false,
            hasFavoriteTag: false,
          },
          {
            id: 'local-2',
            activeCatalogSceneId: null,
            linkedCatalogRefs: ['FANSDB|scene-2'],
            title: 'Local Scene Two',
            description: null,
            imageUrl: null,
            studioId: null,
            studio: null,
            studioImageUrl: null,
            performerIds: [],
            performerNames: [],
            tagIds: [],
            tagNames: [],
            releaseDate: null,
            duration: null,
            viewUrl: 'http://stash.local/scenes/local-2',
            createdAt: null,
            updatedAt: null,
            hasFavoritePerformer: false,
            favoriteStudio: false,
            hasFavoriteTag: false,
          },
        ],
      })
      .mockResolvedValueOnce({
        total: 3,
        page: 2,
        perPage: 100,
        hasMore: false,
        items: [
          {
            id: 'local-3',
            activeCatalogSceneId: null,
            linkedCatalogRefs: [],
            title: 'Unlinked Local Scene',
            description: null,
            imageUrl: null,
            studioId: null,
            studio: null,
            studioImageUrl: null,
            performerIds: [],
            performerNames: [],
            tagIds: [],
            tagNames: [],
            releaseDate: null,
            duration: null,
            viewUrl: 'http://stash.local/scenes/local-3',
            createdAt: null,
            updatedAt: null,
            hasFavoritePerformer: false,
            favoriteStudio: false,
            hasFavoriteTag: false,
          },
        ],
      });

    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncStashAvailability('test');

    expect(getLocalLibraryScenePageMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        baseUrl: 'http://stash.local',
      }),
      {
        page: 1,
        perPage: 100,
      },
      'STASHDB',
    );
    expect(getLocalLibraryScenePageMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        baseUrl: 'http://stash.local',
      }),
      {
        page: 2,
        perPage: 100,
      },
      'STASHDB',
    );
    expect(librarySceneIndexStore.get('local-1')).toEqual(
      expect.objectContaining({
        stashSceneId: 'local-1',
        linkedStashId: 'scene-1',
        linkedCatalogRefs: ['STASHDB|scene-1', 'FANSDB|scene-1'],
        title: 'Local Scene One',
        tagIds: ['tag-1'],
        lastSyncedAt: expect.any(Date),
      }),
    );
    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        stashAvailable: true,
        computedLifecycle: 'AVAILABLE',
      }),
    );
    expect(sceneIndexStore.get('scene-2')).toBeUndefined();
    expect(sceneIndexStore.get('scene-stale')).toEqual(
      expect.objectContaining({
        stashAvailable: false,
        computedLifecycle: 'NOT_REQUESTED',
      }),
    );
    expectInteractiveTransactionsToUseIndexWriteOptions(prisma);
  });

  it('does not treat an inactive-provider raw id as locally available during library projection', async () => {
    configuredStashdbIntegration.baseUrl = 'https://fansdb.cc/graphql';

    const { dbService, sceneIndexStore, librarySceneIndexStore } =
      createDbMock({
        sceneIndexRows: [
          buildSceneIndexRow({
            stashId: 'shared-123',
            stashAvailable: true,
            computedLifecycle: 'AVAILABLE',
            lifecycleSortOrder: 90,
          }),
        ],
      });

    getLocalLibraryScenePageMock.mockResolvedValue({
      total: 1,
      page: 1,
      perPage: 100,
      hasMore: false,
      items: [
        {
          id: 'local-1',
          activeCatalogSceneId: null,
          linkedCatalogRefs: ['STASHDB|shared-123'],
          title: 'Local Scene One',
          description: 'Only linked to StashDB.',
          imageUrl: 'http://stash.local/images/local-1.jpg',
          studioId: null,
          studio: null,
          studioImageUrl: null,
          performerIds: [],
          performerNames: [],
          tagIds: [],
          tagNames: [],
          releaseDate: null,
          duration: null,
          viewUrl: 'http://stash.local/scenes/local-1',
          createdAt: null,
          updatedAt: null,
          hasFavoritePerformer: false,
          favoriteStudio: false,
          hasFavoriteTag: false,
        },
      ],
    });

    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncStashAvailability('test');

    expect(getLocalLibraryScenePageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'http://stash.local',
      }),
      {
        page: 1,
        perPage: 100,
      },
      'FANSDB',
    );
    expect(librarySceneIndexStore.get('local-1')).toEqual(
      expect.objectContaining({
        stashSceneId: 'local-1',
        linkedStashId: null,
        linkedCatalogRefs: ['STASHDB|shared-123'],
      }),
    );
    expect(sceneIndexStore.get('shared-123')).toEqual(
      expect.objectContaining({
        stashAvailable: false,
        computedLifecycle: 'NOT_REQUESTED',
      }),
    );
  });

  it('retries a deadlocked targeted stash-availability scene-index batch', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          requestStatus: RequestStatus.REQUESTED,
          computedLifecycle: 'REQUESTED',
          lifecycleSortOrder: 3,
        }),
      ],
      sceneIndexSummaryRow: {
        key: 'GLOBAL',
        indexedScenes: 1,
        acquisitionTrackedScenes: 1,
        requestedCount: 1,
        downloadingCount: 0,
        importPendingCount: 0,
        failedCount: 0,
        metadataPendingCount: 1,
        metadataRetryableCount: 0,
      },
    });
    let attempts = 0;
    const originalTransaction = dbService.db.transaction.bind(dbService.db);
    jest.spyOn(dbService.db, 'transaction').mockImplementation(
      async (callback: Parameters<typeof dbService.db.transaction>[0]) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('DriverAdapterError: deadlock detected');
        }

        return originalTransaction(callback);
      },
    );
    findScenesByStashIdMock.mockResolvedValue([{ id: 'local-1' }]);

    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncStashAvailability('test', ['scene-1']);

    expect(attempts).toBe(2);
    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        stashAvailable: true,
        computedLifecycle: 'AVAILABLE',
      }),
    );
  });

  it('trusts missing scenes as NOT_REQUESTED when the evidence index is fresh and comprehensive', async () => {
    const now = Date.now();
    const { dbService } = createDbMock({
      syncStateRows: [
        {
          jobName: INDEXING_JOB_NAMES.REQUEST_ROWS,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 30_000),
        },
        {
          jobName: INDEXING_JOB_NAMES.WHISPARR_MOVIES,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 5 * 60_000),
        },
        {
          jobName: INDEXING_JOB_NAMES.LIBRARY_PROJECTION,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 5 * 60_000),
        },
      ],
    });
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await expect(service.canResolveUnknownScenesAsNotRequested()).resolves.toBe(
      true,
    );
  });

  it('keeps remote fallback enabled when a required evidence snapshot is stale', async () => {
    const now = Date.now();
    const { dbService } = createDbMock({
      syncStateRows: [
        {
          jobName: INDEXING_JOB_NAMES.REQUEST_ROWS,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 30_000),
        },
        {
          jobName: INDEXING_JOB_NAMES.WHISPARR_MOVIES,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 5 * 60_000),
        },
        {
          jobName: INDEXING_JOB_NAMES.LIBRARY_PROJECTION,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 21 * 60_000),
        },
      ],
    });
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await expect(service.canResolveUnknownScenesAsNotRequested()).resolves.toBe(
      false,
    );
  });

  it('uses targeted provider lookups for immediate refresh without triggering broad snapshots', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          requestStatus: RequestStatus.REQUESTED,
          computedLifecycle: 'REQUESTED',
          lifecycleSortOrder: 3,
        }),
      ],
      requestRows: [
        {
          stashId: 'scene-1',
          status: RequestStatus.REQUESTED,
          updatedAt: new Date('2026-03-27T00:00:00.000Z'),
        },
      ],
    });
    findMovieByStashIdMock.mockResolvedValue({
      movieId: 77,
      stashId: 'scene-1',
      hasFile: false,
    });
    findScenesByStashIdMock.mockResolvedValue([
      {
        id: 'local-1',
      },
    ]);

    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.requestImmediateRefresh(['scene-1'], 'request-submitted');

    expect(findMovieByStashIdMock).toHaveBeenCalledWith(
      'scene-1',
      expect.objectContaining({
        baseUrl: 'http://whisparr.local',
      }),
    );
    expect(findScenesByStashIdMock).toHaveBeenCalledWith(
      'scene-1',
      expect.objectContaining({
        baseUrl: 'http://stash.local',
      }),
      {
        providerKey: 'STASHDB',
      },
    );
    expect(getQueueSnapshotMock).not.toHaveBeenCalled();
    expect(getMovieSnapshotMock).not.toHaveBeenCalled();
    expect(getLocalLibraryScenePageMock).not.toHaveBeenCalled();
    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        whisparrMovieId: 77,
        stashAvailable: true,
      }),
    );
  });

  it('exposes persisted sync metrics and freshness details in indexing status', async () => {
    const now = Date.now();
    const { dbService } = createDbMock({
      syncStateRows: [
        {
          jobName: INDEXING_JOB_NAMES.REQUEST_ROWS,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 30_000),
          lastDurationMs: 120,
          lastProcessedCount: 3,
          lastUpdatedCount: 3,
          lastRunReason: 'request-sync',
        },
        {
          jobName: INDEXING_JOB_NAMES.WHISPARR_MOVIES,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 2 * 60_000),
          lastDurationMs: 1_500,
          lastProcessedCount: 40,
          lastUpdatedCount: 12,
          lastRunReason: 'interval',
        },
        {
          jobName: INDEXING_JOB_NAMES.LIBRARY_PROJECTION,
          status: SyncJobStatus.SUCCEEDED,
          lastSuccessAt: new Date(now - 2 * 60_000),
          lastDurationMs: 900,
          lastProcessedCount: 50,
          lastUpdatedCount: 8,
          lastRunReason: 'interval',
        },
      ],
      sceneIndexSummaryRow: {
        key: 'GLOBAL',
        indexedScenes: 120,
        acquisitionTrackedScenes: 14,
        requestedCount: 4,
        downloadingCount: 5,
        importPendingCount: 3,
        failedCount: 2,
        metadataPendingCount: 6,
        metadataRetryableCount: 1,
        lastIndexWriteAt: new Date('2026-03-27T01:00:00.000Z'),
      },
    });

    // Use a real SyncStateService so listStates() reads from the mock DB's syncStateStore.
    const realSyncStateService = new SyncStateService(dbService);
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      realSyncStateService,
    );

    await expect(service.getSyncStatus()).resolves.toEqual(
      expect.objectContaining({
        totals: expect.objectContaining({
          indexedScenes: 120,
          acquisitionTrackedScenes: 14,
          metadataBacklogScenes: 7,
          metadataHydration: {
            pending: 6,
            retryable: 1,
          },
        }),
        freshness: expect.objectContaining({
          requestRowsFresh: true,
          whisparrMoviesFresh: true,
          stashAvailabilityFresh: true,
          canResolveUnknownScenesAsNotRequested: true,
          acquisitionCountsSource: 'scene-index-summary',
          lastIndexWriteAt: '2026-03-27T01:00:00.000Z',
        }),
        jobs: expect.arrayContaining([
          expect.objectContaining({
            jobName: INDEXING_JOB_NAMES.WHISPARR_MOVIES,
            lastDurationMs: 1_500,
            processedCount: 40,
            updatedCount: 12,
            lastRunReason: 'interval',
          }),
        ]),
      }),
    );
  });

  it('includes known indexing jobs with idle defaults before they have run', async () => {
    const { dbService } = createDbMock({
      sceneIndexSummaryRow: {
        key: 'GLOBAL',
        indexedScenes: 0,
        acquisitionTrackedScenes: 0,
        requestedCount: 0,
        downloadingCount: 0,
        importPendingCount: 0,
        failedCount: 0,
        metadataPendingCount: 0,
        metadataRetryableCount: 0,
        lastIndexWriteAt: null,
      },
    });

    // Use a real SyncStateService so listStates() reads from the mock DB (empty syncStateStore → idle defaults).
    const realSyncStateService = new SyncStateService(dbService);
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      realSyncStateService,
    );

    const status = await service.getSyncStatus();

    expect(status.jobs).toEqual([
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.BOOTSTRAP,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.REQUEST_ROWS,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.WHISPARR_QUEUE,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.WHISPARR_MOVIES,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.LIBRARY_PROJECTION,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.STASH_AVAILABILITY,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.METADATA_BACKFILL,
        status: SyncJobStatus.IDLE,
        lastSuccessAt: null,
      }),
    ]);
  });

  it('runs metadata backfill on the accelerated 10-second cadence while metadata is missing', async () => {
    const { dbService } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          title: null,
          imageUrl: null,
          studioName: null,
          metadataLastSyncedAt: null,
        }),
      ],
      syncStateRow: {
        lastSuccessAt: new Date(Date.now() - 11_000),
      },
    });
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncMetadataBackfill('interval');

    expect(runWithLeaseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        jobName: 'scene-index-metadata-backfill',
      }),
      expect.any(Function),
    );
    expect(getSceneMetadataByIdsMock).toHaveBeenCalledWith(
      ['scene-1'],
      expect.objectContaining({
        baseUrl: 'http://stashdb.local',
      }),
    );
  });

  it('skips scheduled metadata backfill when metadata was hydrated successfully but remains sparse', async () => {
    const { dbService } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          title: null,
          imageUrl: null,
          studioName: null,
          metadataHydrationState: MetadataHydrationState.HYDRATED,
          metadataLastSyncedAt: new Date('2026-03-27T00:00:00.000Z'),
        }),
      ],
      syncStateRow: {
        lastSuccessAt: new Date(Date.now() - 5 * 60_000),
      },
    });
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    const result = await service.syncMetadataBackfill('interval');

    expect(result).toBeNull();
    expect(runWithLeaseMock).not.toHaveBeenCalled();
    expect(getSceneMetadataByIdsMock).not.toHaveBeenCalled();
  });

  it('short-circuits repeated metadata backfill checks during the idle cache window', async () => {
    const { dbService } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          metadataHydrationState: MetadataHydrationState.HYDRATED,
          metadataLastSyncedAt: new Date(),
        }),
      ],
      syncStateRow: {
        lastSuccessAt: new Date(Date.now() - 5 * 60_000),
      },
    });
<<<<<<< HEAD
=======
    const sceneIndex = (
      prisma as unknown as {
        sceneIndex: { count: jest.Mock };
      }
    ).sceneIndex;
>>>>>>> upstream/main
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncMetadataBackfill('interval');
    await service.syncMetadataBackfill('interval');

    expect(runWithLeaseMock).not.toHaveBeenCalled();
  });

  it('recomputes scheduled metadata backfill after sync queues pending metadata work', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
          metadataHydrationState: MetadataHydrationState.HYDRATED,
          metadataLastSyncedAt: new Date(),
        }),
      ],
      syncStateRow: {
        lastSuccessAt: new Date(Date.now() - 5 * 60_000),
      },
    });
    getMovieSnapshotMock.mockResolvedValue([
      {
        movieId: 22,
        stashId: 'scene-new',
        hasFile: false,
      },
    ]);
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );

    await service.syncMetadataBackfill('interval');

    expect(runWithLeaseMock).not.toHaveBeenCalled();

    await service.syncWhisparrMovies('test');

    expect(sceneIndexStore.get('scene-new')).toEqual(
      expect.objectContaining({
        metadataHydrationState: MetadataHydrationState.PENDING,
      }),
    );

    runWithLeaseMock.mockClear();
    await service.syncMetadataBackfill('interval');

    expect(runWithLeaseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        jobName: INDEXING_JOB_NAMES.METADATA_BACKFILL,
      }),
      expect.any(Function),
    );
    expect(getSceneMetadataByIdsMock).toHaveBeenCalledWith(
      ['scene-new'],
      expect.objectContaining({
        baseUrl: 'http://stashdb.local',
      }),
    );
    expect(sceneIndexStore.get('scene-new')).toEqual(
      expect.objectContaining({
        metadataHydrationState: MetadataHydrationState.HYDRATED,
        title: 'Title scene-new',
      }),
    );
  });

  it('clears metadata hydration in-flight IDs after a failed metadata batch', async () => {
    const { dbService, sceneIndexStore } = createDbMock({
      sceneIndexRows: [
        buildSceneIndexRow({
          stashId: 'scene-1',
        }),
      ],
    });
    getSceneMetadataByIdsMock.mockRejectedValueOnce(new Error('network stall'));
    const service = new IndexingService(
      dbService,
      integrationsService,
      catalogProviderService,
      whisparrAdapter,
      stashAdapter,
      stashdbAdapter,
      syncStateService,
    );
    const internals = service as unknown as {
      metadataHydrationInFlight: Set<string>;
    };

    await service.hydrateMetadataForStashIds(['scene-1'], 'test');

    expect(internals.metadataHydrationInFlight.size).toBe(0);
    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        metadataHydrationState: MetadataHydrationState.FAILED_RETRYABLE,
        metadataRetryAfterAt: expect.any(Date),
      }),
    );

    getSceneMetadataByIdsMock.mockResolvedValueOnce([
      {
        id: 'scene-1',
        title: 'Recovered scene',
        details: null,
        imageUrl: null,
        studioId: null,
        studioName: null,
        studioImageUrl: null,
        releaseDate: null,
        duration: null,
      },
    ]);

    await service.hydrateMetadataForStashIds(['scene-1'], 'test-retry');

    expect(getSceneMetadataByIdsMock).toHaveBeenCalledTimes(2);
    expect(sceneIndexStore.get('scene-1')).toEqual(
      expect.objectContaining({
        metadataHydrationState: MetadataHydrationState.HYDRATED,
        title: 'Recovered scene',
      }),
    );
  });
});
