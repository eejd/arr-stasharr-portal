import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import {
  HomeRailContentType,
  HomeRailKey,
  HomeRailKind,
  HomeRailSource,
  homeRail as homeRailTable,
  integrationConfig as integrationConfigTable,
} from '../db/schema';
import { LibraryService } from '../library/library.service';
import { CatalogProviderService } from '../providers/catalog/catalog-provider.service';
import { SceneStatusService } from '../scene-status/scene-status.service';
import { StashAdapter } from '../providers/stash/stash.adapter';
import { StashdbAdapter } from '../providers/stashdb/stashdb.adapter';
import { HybridScenesService } from '../hybrid-scenes/hybrid-scenes.service';
import { HomeService } from './home.service';

const now = new Date('2026-03-24T00:00:00.000Z');

function buildRail(overrides: Partial<Record<string, unknown>> = {}): Row {
  return {
    id: 'rail-default',
    key: null,
    kind: HomeRailKind.CUSTOM,
    source: HomeRailSource.STASHDB,
    contentType: HomeRailContentType.SCENES,
    title: 'Custom Rail',
    subtitle: 'Custom subtitle',
    enabled: true,
    sortOrder: 0,
    config: {
      sort: 'DATE',
      direction: 'DESC',
      favorites: null,
      tagIds: [],
      tagNames: [],
      tagMode: null,
      studioIds: [],
      studioNames: [],
      limit: 16,
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildStashRail(overrides: Partial<Record<string, unknown>> = {}): Row {
  return buildRail({
    source: HomeRailSource.STASH,
    config: {
      sort: 'CREATED_AT',
      direction: 'DESC',
      titleQuery: null,
      tagIds: [],
      tagNames: [],
      tagMode: null,
      studioIds: [],
      studioNames: [],
      favoritePerformersOnly: false,
      favoriteStudiosOnly: false,
      favoriteTagsOnly: false,
      limit: 16,
    },
    ...overrides,
  });
}

function buildHybridRail(overrides: Partial<Record<string, unknown>> = {}): Row {
  return buildRail({
    source: HomeRailSource.HYBRID,
    config: {
      sort: 'DATE',
      direction: 'DESC',
      stashdbFavorites: null,
      tagIds: [],
      tagNames: [],
      tagMode: null,
      studioIds: [],
      studioNames: [],
      stashFavoritePerformersOnly: false,
      stashFavoriteStudiosOnly: false,
      stashFavoriteTagsOnly: false,
      libraryAvailability: 'MISSING_FROM_LIBRARY',
      limit: 16,
    },
    ...overrides,
  });
}

function createDbMock(initialRails: Row[] = [], initialIntegrations: Row[] = []) {
  // homeRail: conflict target is homeRail.key (unique column), so use key ?? id as PK
  const railStore = new Map<string, Row>(
    initialRails.map((r) => [String((r.key as string | null) ?? r.id), r]),
  );
  const integrationStore = new Map<string, Row>(
    initialIntegrations.map((r) => [String(r.type), r]),
  );
  const tableMap = new Map([
    [homeRailTable, { store: railStore, primaryKey: (r: Row) => String((r.key as string | null) ?? r.id) }],
    [integrationConfigTable, { store: integrationStore, primaryKey: (r: Row) => String(r.type) }],
  ]);
  const db = createMockDb(tableMap);
  return { dbService: { db } as unknown as DbService, railStore, integrationStore };
}

describe('HomeService', () => {
  const libraryGetScenesPreviewMock = jest.fn();
  const libraryGetScenesFeedMock = jest.fn();
  const librarySearchTagsMock = jest.fn();
  const librarySearchStudiosMock = jest.fn();
  const stashGetLocalSceneFeedMock = jest.fn();
  const stashSearchTagsMock = jest.fn();
  const stashSearchStudiosMock = jest.fn();
  const stashFindScenesByStashIdMock = jest.fn();
  const stashdbGetScenesBySortMock = jest.fn();
  const sceneStatusResolveForScenesMock = jest.fn();

  const libraryService = {
    getScenesPreview: libraryGetScenesPreviewMock,
    getScenesFeed: libraryGetScenesFeedMock,
    searchTags: librarySearchTagsMock,
    searchStudios: librarySearchStudiosMock,
  } as unknown as LibraryService;

  const stashAdapter = {
    getLocalSceneFeed: stashGetLocalSceneFeedMock,
    searchTags: stashSearchTagsMock,
    searchStudios: stashSearchStudiosMock,
    findScenesByStashId: stashFindScenesByStashIdMock,
  } as unknown as StashAdapter;

  const stashdbAdapter = {
    getScenesBySort: stashdbGetScenesBySortMock,
  } as unknown as StashdbAdapter;

  const sceneStatusService = {
    resolveForScenes: sceneStatusResolveForScenesMock,
  } as unknown as SceneStatusService;
  const catalogProviderService = {
    getConfiguredCatalogProvider: jest.fn(),
  } as unknown as CatalogProviderService;

  let dbService: DbService;
  let railStore: Map<string, Row>;
  let integrationStore: Map<string, Row>;
  let service: HomeService;
  let hybridScenesService: HybridScenesService;

  beforeEach(() => {
    jest.clearAllMocks();

    const mock = createDbMock();
    dbService = mock.dbService;
    railStore = mock.railStore;
    integrationStore = mock.integrationStore;

    libraryGetScenesPreviewMock.mockResolvedValue([]);
    libraryGetScenesFeedMock.mockResolvedValue({
      total: 0,
      page: 1,
      perPage: 16,
      hasMore: false,
      items: [],
    });
    librarySearchTagsMock.mockResolvedValue([]);
    librarySearchStudiosMock.mockResolvedValue([]);
    sceneStatusResolveForScenesMock.mockResolvedValue(new Map());
    catalogProviderService.getConfiguredCatalogProvider = jest
      .fn()
      .mockResolvedValue({
        integrationType: 'STASHDB',
        providerKey: 'STASHDB',
        label: 'StashDB',
        baseUrl: 'http://stashdb.local/graphql',
        apiKey: 'stashdb-secret',
      });
    hybridScenesService = new HybridScenesService(stashAdapter, stashdbAdapter);
    service = new HomeService(
      dbService,
      libraryService,
      catalogProviderService,
      sceneStatusService,
      hybridScenesService,
    );
  });

  it('bootstraps built-in rails, disables legacy hybrid rails, and returns supported rails in sort order', async () => {
    // Pre-populate with the 3 built-in rails so listRails returns them
    const builtIn1 = buildRail({
      id: 'built-in-1',
      key: HomeRailKey.FAVORITE_STUDIOS,
      kind: HomeRailKind.BUILTIN,
      title: 'Latest From Favorite Studios',
      subtitle: 'Studios subtitle',
      sortOrder: 0,
    });
    const builtIn2 = buildRail({
      id: 'built-in-2',
      key: HomeRailKey.FAVORITE_PERFORMERS,
      kind: HomeRailKind.BUILTIN,
      title: 'Latest From Favorite Performers',
      subtitle: 'Performers subtitle',
      sortOrder: 1,
      config: null,
    });
    const builtIn3 = buildStashRail({
      id: 'built-in-3',
      key: HomeRailKey.RECENTLY_ADDED_LIBRARY,
      kind: HomeRailKind.BUILTIN,
      title: 'Recently Added to Library',
      subtitle: 'Library subtitle',
      sortOrder: 2,
    });
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, builtIn1);
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, builtIn2);
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, builtIn3);

    const result = await service.getRails();

    expect(result.map((rail) => rail.key)).toEqual([
      'FAVORITE_STUDIOS',
      'FAVORITE_PERFORMERS',
      'RECENTLY_ADDED_LIBRARY',
    ]);
    expect(result[0]).toMatchObject({
      kind: 'BUILTIN',
      editable: false,
      deletable: false,
      config: { favorites: 'STUDIO', limit: 16 },
    });
    expect(result[1]).toMatchObject({
      config: { favorites: 'PERFORMER', limit: 16 },
    });
    expect(result[2]).toMatchObject({
      source: 'STASH',
      config: { sort: 'CREATED_AT', direction: 'DESC', limit: 16 },
    });
  });

  it('creates a custom StashDB scenes rail', async () => {
    // Pre-populate built-ins so ensureDefaultRails finds them, and to set sortOrder
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    const result = await service.createRail({
      source: 'STASHDB',
      title: ' Weekend Queue ',
      subtitle: '  ',
      enabled: true,
      config: {
        sort: 'TRENDING',
        direction: 'ASC',
        favorites: 'ALL',
        tagIds: ['tag-1', 'tag-1', 'tag-2'],
        tagNames: ['Feature', 'Feature', 'Spotlight'],
        tagMode: 'AND',
        studioIds: ['studio-1'],
        studioNames: ['Pulse'],
        limit: 40,
      },
    });

    expect(result).toMatchObject({
      kind: 'CUSTOM',
      editable: true,
      deletable: true,
      title: 'Weekend Queue',
      subtitle: null,
      config: {
        sort: 'TRENDING',
        direction: 'ASC',
        favorites: 'ALL',
        tagIds: ['tag-1', 'tag-2'],
        tagNames: ['Feature', 'Spotlight'],
        tagMode: 'AND',
        studioIds: ['studio-1'],
        studioNames: ['Pulse'],
        limit: 30, // clamped to max 30
      },
    });
    expect(result.sortOrder).toBe(3);
  });

  it('creates a custom Stash rail with the constrained local-library config', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    const result = await service.createRail({
      source: 'STASH',
      title: ' Newest Library Scenes ',
      subtitle: '',
      enabled: true,
      config: {
        sort: 'CREATED_AT',
        direction: 'DESC',
        limit: 22,
      },
    });

    expect(result).toMatchObject({
      source: 'STASH',
      title: 'Newest Library Scenes',
      config: {
        sort: 'CREATED_AT',
        direction: 'DESC',
        titleQuery: null,
        tagIds: [],
        tagNames: [],
        tagMode: null,
        studioIds: [],
        studioNames: [],
        favoritePerformersOnly: false,
        favoriteStudiosOnly: false,
        favoriteTagsOnly: false,
        limit: 22,
      },
    });
  });

  it('rejects creation of custom hybrid rails', async () => {
    await expect(
      service.createRail({
        source: 'HYBRID' as never,
        title: ' Missing Favorite Studios ',
        subtitle: '',
        enabled: true,
        config: {
          sort: 'DATE',
          direction: 'DESC',
          limit: 18,
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updates a custom rail config and metadata', async () => {
    const customRail = buildRail({ id: 'custom-1', key: null });
    railStore.set('custom-1', customRail);
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    const result = await service.updateRail('custom-1', {
      source: 'STASHDB',
      title: 'Fresh Picks',
      subtitle: 'Updated subtitle',
      enabled: false,
      config: {
        sort: 'UPDATED_AT',
        direction: 'DESC',
        favorites: null,
        tagIds: [],
        tagNames: [],
        tagMode: null,
        studioIds: ['studio-2', 'studio-3'],
        studioNames: ['North', 'South'],
        limit: 12,
      },
    });

    expect(result).toMatchObject({
      id: 'custom-1',
      title: 'Fresh Picks',
      enabled: false,
      config: {
        sort: 'UPDATED_AT',
        studioIds: ['studio-2', 'studio-3'],
      },
    });
  });

  it('updates a custom Stash rail and keeps source immutable', async () => {
    const customStashRail = buildStashRail({
      id: 'custom-stash-1',
      key: null,
      config: {
        sort: 'UPDATED_AT',
        direction: 'ASC',
        titleQuery: 'anthology',
        tagIds: ['tag-1', 'tag-2'],
        tagNames: ['Feature', 'Archive'],
        tagMode: 'AND',
        studioIds: ['studio-1'],
        studioNames: ['Pulse'],
        favoritePerformersOnly: true,
        favoriteStudiosOnly: false,
        favoriteTagsOnly: false,
        limit: 10,
      },
    });
    railStore.set('custom-stash-1', customStashRail);
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    const result = await service.updateRail('custom-stash-1', {
      source: 'STASH',
      title: 'Library A-Z',
      subtitle: null,
      enabled: true,
      config: {
        sort: 'TITLE',
        direction: 'ASC',
        titleQuery: 'archive',
        tagIds: ['tag-1'],
        tagNames: ['Feature'],
        tagMode: 'OR',
        studioIds: ['studio-3'],
        studioNames: ['North'],
        favoritePerformersOnly: false,
        favoriteStudiosOnly: true,
        favoriteTagsOnly: true,
        limit: 12,
      },
    });

    expect(result).toMatchObject({
      source: 'STASH',
      config: {
        sort: 'TITLE',
        direction: 'ASC',
        titleQuery: 'archive',
        tagIds: ['tag-1'],
        studioIds: ['studio-3'],
        favoriteStudiosOnly: true,
      },
    });
  });

  it('rejects editing legacy hybrid rails', async () => {
    const hybridRail = buildHybridRail({ id: 'custom-hybrid-1', key: null });
    railStore.set('custom-hybrid-1', hybridRail);
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    await expect(
      service.updateRail('custom-hybrid-1', {
        source: 'STASHDB',
        title: 'Already in Library Favorites',
        subtitle: 'Updated subtitle',
        enabled: false,
        config: {
          sort: 'TITLE',
          direction: 'ASC',
          limit: 12,
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects unsupported source-specific config pollution, hybrid source attempts, and source switching', async () => {
    await expect(
      service.createRail({
        source: 'STASH',
        title: 'Bad Stash Rail',
        subtitle: null,
        enabled: true,
        config: {
          sort: 'CREATED_AT',
          direction: 'DESC',
          favorites: 'ALL',
          limit: 16,
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const customRail = buildRail({ id: 'custom-1', key: null });
    railStore.set('custom-1', customRail);
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    await expect(
      service.updateRail('custom-1', {
        source: 'HYBRID' as never,
        title: 'Bad Hybrid Rail',
        subtitle: null,
        enabled: true,
        config: {
          sort: 'DATE',
          direction: 'DESC',
          limit: 16,
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.updateRail('custom-1', {
        source: 'STASH',
        title: 'Crossed wires',
        subtitle: null,
        enabled: true,
        config: {
          sort: 'CREATED_AT',
          direction: 'DESC',
          limit: 16,
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('deletes a custom rail and reindexes sort order', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    // custom-1 at sortOrder 1 will be deleted
    railStore.set('custom-1', buildRail({ id: 'custom-1', key: null, sortOrder: 1 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 3 }));

    await service.deleteRail('custom-1');

    // custom-1 should be gone
    expect(railStore.has('custom-1')).toBe(false);
    // built-in-2 should have been reindexed from sortOrder=2 to sortOrder=1
    const reindexed = Array.from(railStore.values()).find((r) => r.id === 'built-in-2');
    expect(reindexed?.sortOrder).toBe(1);
  });

  it('rejects deletion of a built-in rail', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({
      id: 'built-in-1',
      key: HomeRailKey.FAVORITE_STUDIOS,
      kind: HomeRailKind.BUILTIN,
    }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    await expect(service.deleteRail('built-in-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects editing a missing rail', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    await expect(
      service.updateRail('missing', {
        source: 'STASHDB',
        title: 'Missing',
        subtitle: null,
        enabled: true,
        config: {
          sort: 'DATE',
          direction: 'DESC',
          favorites: null,
          tagIds: [],
          tagNames: [],
          tagMode: null,
          studioIds: [],
          studioNames: [],
          limit: 16,
        },
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updates enabled state and order by persisted rail id', async () => {
    const builtIn1 = buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 });
    const custom1 = buildRail({ id: 'custom-1', key: null, sortOrder: 1 });
    const builtIn2 = buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 2 });
    const builtIn3 = buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 3 });
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, builtIn1);
    railStore.set('custom-1', custom1);
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, builtIn2);
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, builtIn3);

    const result = await service.updateRails({
      rails: [
        { id: 'built-in-2', enabled: true },
        { id: 'built-in-1', enabled: false },
        { id: 'custom-1', enabled: true },
        { id: 'built-in-3', enabled: true },
      ],
    });

    // The store should reflect the new sort orders
    const updatedBuiltIn2 = Array.from(railStore.values()).find((r) => r.id === 'built-in-2');
    const updatedBuiltIn1 = Array.from(railStore.values()).find((r) => r.id === 'built-in-1');
    expect(updatedBuiltIn2?.sortOrder).toBe(0);
    expect(updatedBuiltIn2?.enabled).toBe(true);
    expect(updatedBuiltIn1?.sortOrder).toBe(1);
    expect(updatedBuiltIn1?.enabled).toBe(false);

    expect(result.map((rail) => rail.id)).toEqual([
      'built-in-2',
      'built-in-1',
      'custom-1',
      'built-in-3',
    ]);
  });

  it('rejects duplicate ids in the reorder payload', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));

    await expect(
      service.updateRails({
        rails: [
          { id: 'built-in-1', enabled: true },
          { id: 'built-in-1', enabled: false },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns projection-backed rail items for the recently added library built-in', async () => {
    // ensureDefaultRails will overwrite config with DEFAULT_HOME_RAILS values (limit: 16).
    // Pre-populate with the default limit so the test reflects actual service behavior.
    const builtIn3 = buildStashRail({
      id: 'built-in-3',
      key: HomeRailKey.RECENTLY_ADDED_LIBRARY,
      kind: HomeRailKind.BUILTIN,
      title: 'Recently Added to Library',
      config: {
        sort: 'CREATED_AT',
        direction: 'DESC',
        titleQuery: null,
        tagIds: [],
        tagNames: [],
        tagMode: null,
        studioIds: [],
        studioNames: [],
        favoritePerformersOnly: false,
        favoriteStudiosOnly: false,
        favoriteTagsOnly: false,
        limit: 16,
      },
    });
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, builtIn3);

    libraryGetScenesPreviewMock.mockResolvedValue([
      {
        id: '411',
        title: 'Fresh Library Scene',
        description: null,
        imageUrl: '/api/media/stash/scenes/411/screenshot',
        cardImageUrl: '/api/media/stash/scenes/411/screenshot',
        studioId: 'studio-1',
        studio: 'Archive',
        studioImageUrl: '/api/media/stash/studios/studio-1/logo',
        releaseDate: '2026-03-24',
        duration: 1800,
        type: 'SCENE',
        source: 'STASH',
        viewUrl: 'http://stash.local/scenes/411',
        activeCatalogSceneId: null,
      },
    ]);

    const result = await service.getRailContent('built-in-3');

    expect(libraryGetScenesPreviewMock).toHaveBeenCalledWith(
      16,
      'CREATED_AT',
      'DESC',
      undefined,
      [],
      undefined,
      [],
      false,
      false,
      false,
    );
    expect(libraryGetScenesFeedMock).not.toHaveBeenCalled();
    expect(stashGetLocalSceneFeedMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      items: [
        expect.objectContaining({
          id: '411',
          source: 'STASH',
          requestable: false,
          imageUrl: '/api/media/stash/scenes/411/screenshot',
          cardImageUrl: '/api/media/stash/scenes/411/screenshot',
          studioImageUrl: '/api/media/stash/studios/studio-1/logo',
          viewUrl: 'http://stash.local/scenes/411',
          status: { state: 'AVAILABLE' },
        }),
      ],
      message: null,
    });
  });

  it('loads the built-in library rail without requiring live stash integration', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({
      id: 'built-in-3',
      key: HomeRailKey.RECENTLY_ADDED_LIBRARY,
      kind: HomeRailKind.BUILTIN,
    }));

    libraryGetScenesPreviewMock.mockResolvedValue([
      {
        id: '512',
        title: 'Indexed Library Scene',
        description: 'Served from the projection.',
        imageUrl: '/api/media/stash/scenes/512/screenshot',
        cardImageUrl: '/api/media/stash/scenes/512/screenshot',
        studioId: 'studio-9',
        studio: 'Signal',
        studioImageUrl: '/api/media/stash/studios/studio-9/logo',
        releaseDate: '2026-03-25',
        duration: 900,
        type: 'SCENE',
        source: 'STASH',
        viewUrl: 'http://stash.local/scenes/512',
        activeCatalogSceneId: null,
      },
    ]);

    await expect(service.getRailContent('built-in-3')).resolves.toEqual({
      items: [
        expect.objectContaining({
          id: '512',
          viewUrl: 'http://stash.local/scenes/512',
          status: { state: 'AVAILABLE' },
        }),
      ],
      message: null,
    });
    expect(libraryGetScenesFeedMock).not.toHaveBeenCalled();
    expect(stashGetLocalSceneFeedMock).not.toHaveBeenCalled();
  });

  it('returns a helpful message when the indexed library query fails for a stash rail', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({
      id: 'built-in-3',
      key: HomeRailKey.RECENTLY_ADDED_LIBRARY,
      kind: HomeRailKind.BUILTIN,
    }));
    libraryGetScenesPreviewMock.mockRejectedValue(
      new Error('projection timeout'),
    );

    await expect(service.getRailContent('built-in-3')).resolves.toEqual({
      items: [],
      message: 'Unable to load indexed local-library scenes right now.',
    });
    expect(libraryGetScenesFeedMock).not.toHaveBeenCalled();
    expect(stashGetLocalSceneFeedMock).not.toHaveBeenCalled();
  });

  it('loads content for a custom Stash rail through the same local-library path', async () => {
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));
    railStore.set('custom-stash-2', buildStashRail({
      id: 'custom-stash-2',
      key: null,
      kind: HomeRailKind.CUSTOM,
      title: 'Recently Updated Library',
      config: {
        sort: 'UPDATED_AT',
        direction: 'DESC',
        titleQuery: 'anthology',
        tagIds: ['tag-1'],
        tagNames: ['Feature'],
        tagMode: 'AND',
        studioIds: ['studio-5'],
        studioNames: ['Vault'],
        favoritePerformersOnly: true,
        favoriteStudiosOnly: true,
        favoriteTagsOnly: true,
        limit: 9,
      },
    }));
    libraryGetScenesPreviewMock.mockResolvedValue([]);

    await expect(service.getRailContent('custom-stash-2')).resolves.toEqual({
      items: [],
      message: null,
    });
    expect(libraryGetScenesPreviewMock).toHaveBeenCalledWith(
      9,
      'UPDATED_AT',
      'DESC',
      'anthology',
      ['tag-1'],
      'AND',
      ['studio-5'],
      true,
      true,
      true,
    );
    expect(libraryGetScenesFeedMock).not.toHaveBeenCalled();
    expect(stashGetLocalSceneFeedMock).not.toHaveBeenCalled();
  });

  it('does not serve disabled legacy hybrid rails by id', async () => {
    // disableLegacyHybridRails disables HYBRID rails with enabled=true.
    // This rail starts with enabled=false — it remains disabled regardless.
    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));
    railStore.set('custom-hybrid-disabled', buildHybridRail({
      id: 'custom-hybrid-disabled',
      key: null,
      enabled: false,
    }));

    await expect(
      service.getRailContent('custom-hybrid-disabled'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(stashdbGetScenesBySortMock).not.toHaveBeenCalled();
    expect(stashFindScenesByStashIdMock).not.toHaveBeenCalled();
    expect(sceneStatusResolveForScenesMock).not.toHaveBeenCalled();
  });

  it('loads hybrid content by discovering on StashDB and matching in-library scenes in Stash', async () => {
    // disableLegacyHybridRails always disables HYBRID source rails before getRailContent checks.
    // Spy on it to act as a no-op so the test can exercise getHybridRailContent.
    jest.spyOn(service as never, 'disableLegacyHybridRails').mockResolvedValue(undefined);

    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));
    railStore.set('custom-hybrid-2', buildHybridRail({
      id: 'custom-hybrid-2',
      key: null,
      title: 'In Library Favorites',
      config: {
        sort: 'DATE',
        direction: 'DESC',
        stashdbFavorites: 'PERFORMER',
        tagIds: ['tag-2'],
        tagNames: ['Archive'],
        tagMode: 'OR',
        studioIds: ['studio-7'],
        studioNames: ['Studio Seven'],
        stashFavoritePerformersOnly: true,
        stashFavoriteStudiosOnly: false,
        stashFavoriteTagsOnly: true,
        libraryAvailability: 'IN_LIBRARY',
        limit: 6,
      },
    }));
    integrationStore.set('STASH', {
      id: 'integration-stash',
      type: 'STASH',
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://stash.local',
      apiKey: 'stash-secret',
      name: null,
      config: null,
      lastHealthyAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      createdAt: now,
      updatedAt: now,
    });
    stashdbGetScenesBySortMock.mockResolvedValue({
      total: 3,
      scenes: [
        {
          id: 'scene-1',
          title: 'One',
          details: null,
          imageUrl: 'https://stashdb.local/scene-1.jpg',
          studioId: 'studio-7',
          studioName: 'Studio Seven',
          studioImageUrl: null,
          releaseDate: '2025-01-01',
          productionDate: null,
          date: null,
          duration: 1200,
        },
        {
          id: 'scene-2',
          title: 'Two',
          details: null,
          imageUrl: 'https://stashdb.local/scene-2.jpg',
          studioId: 'studio-7',
          studioName: 'Studio Seven',
          studioImageUrl: null,
          releaseDate: '2025-01-02',
          productionDate: null,
          date: null,
          duration: 1300,
        },
        {
          id: 'scene-3',
          title: 'Three',
          details: null,
          imageUrl: 'https://stashdb.local/scene-3.jpg',
          studioId: 'studio-7',
          studioName: 'Studio Seven',
          studioImageUrl: null,
          releaseDate: '2025-01-03',
          productionDate: null,
          date: null,
          duration: 1400,
        },
      ],
    });
    stashFindScenesByStashIdMock.mockImplementation((stashId: string) =>
      Promise.resolve(
        stashId === 'scene-2' ? [] : [{ id: `local-${stashId}` }],
      ),
    );

    const result = await service.getRailContent('custom-hybrid-2');

    expect(stashdbGetScenesBySortMock).toHaveBeenCalledWith({
      baseUrl: 'http://stashdb.local/graphql',
      apiKey: 'stashdb-secret',
      page: 1,
      perPage: 12,
      sort: 'DATE',
      direction: 'DESC',
      favorites: 'PERFORMER',
      studioIds: ['studio-7'],
      tagFilter: {
        tagIds: ['tag-2'],
        mode: 'OR',
      },
    });
    expect(stashFindScenesByStashIdMock).toHaveBeenCalledTimes(3);
    expect(stashFindScenesByStashIdMock).toHaveBeenNthCalledWith(
      1,
      'scene-1',
      {
        baseUrl: 'http://stash.local',
        apiKey: 'stash-secret',
      },
      {
        favoritePerformersOnly: true,
        favoriteStudiosOnly: false,
        favoriteTagsOnly: true,
        providerKey: 'STASHDB',
      },
    );
    expect(sceneStatusResolveForScenesMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      items: [
        expect.objectContaining({
          id: 'scene-1',
          source: 'STASHDB',
          requestable: false,
          status: { state: 'AVAILABLE' },
        }),
        expect.objectContaining({
          id: 'scene-3',
          source: 'STASHDB',
          requestable: false,
          status: { state: 'AVAILABLE' },
        }),
      ],
      message: null,
    });
  });

  it('loads hybrid missing-library content with oversampling and actionable status enrichment', async () => {
    jest.spyOn(service as never, 'disableLegacyHybridRails').mockResolvedValue(undefined);

    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));
    railStore.set('custom-hybrid-3', buildHybridRail({
      id: 'custom-hybrid-3',
      key: null,
      title: 'Missing From Library',
      config: {
        sort: 'UPDATED_AT',
        direction: 'ASC',
        stashdbFavorites: 'STUDIO',
        tagIds: [],
        tagNames: [],
        tagMode: null,
        studioIds: [],
        studioNames: [],
        stashFavoritePerformersOnly: false,
        stashFavoriteStudiosOnly: true,
        stashFavoriteTagsOnly: false,
        libraryAvailability: 'MISSING_FROM_LIBRARY',
        limit: 6,
      },
    }));
    integrationStore.set('STASH', {
      id: 'integration-stash',
      type: 'STASH',
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://stash.local',
      apiKey: 'stash-secret',
      name: null,
      config: null,
      lastHealthyAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      createdAt: now,
      updatedAt: now,
    });
    stashdbGetScenesBySortMock
      .mockResolvedValueOnce({
        total: 18,
        scenes: Array.from({ length: 12 }, (_, index) => ({
          id: `scene-${index + 1}`,
          title: `Scene ${index + 1}`,
          details: null,
          imageUrl: `https://stashdb.local/${index + 1}.jpg`,
          studioId: 'studio-1',
          studioName: 'Studio One',
          studioImageUrl: null,
          releaseDate: `2025-01-${String(index + 1).padStart(2, '0')}`,
          productionDate: null,
          date: null,
          duration: 1200,
        })),
      })
      .mockResolvedValueOnce({
        total: 18,
        scenes: [
          {
            id: 'scene-13',
            title: 'Scene 13',
            details: null,
            imageUrl: 'https://stashdb.local/13.jpg',
            studioId: 'studio-1',
            studioName: 'Studio One',
            studioImageUrl: null,
            releaseDate: '2025-01-13',
            productionDate: null,
            date: null,
            duration: 1200,
          },
          {
            id: 'scene-14',
            title: 'Scene 14',
            details: null,
            imageUrl: 'https://stashdb.local/14.jpg',
            studioId: 'studio-1',
            studioName: 'Studio One',
            studioImageUrl: null,
            releaseDate: '2025-01-14',
            productionDate: null,
            date: null,
            duration: 1200,
          },
        ],
      });
    stashFindScenesByStashIdMock.mockImplementation((stashId: string) =>
      Promise.resolve(
        stashId === 'scene-13' || stashId === 'scene-14'
          ? []
          : [{ id: `local-${stashId}` }],
      ),
    );
    sceneStatusResolveForScenesMock.mockResolvedValue(
      new Map([
        ['scene-13', { state: 'FAILED' }],
        ['scene-14', { state: 'DOWNLOADING' }],
      ]),
    );

    const result = await service.getRailContent('custom-hybrid-3');

    expect(stashdbGetScenesBySortMock).toHaveBeenCalledTimes(2);
    expect(stashFindScenesByStashIdMock).toHaveBeenCalledWith(
      'scene-13',
      {
        baseUrl: 'http://stash.local',
        apiKey: 'stash-secret',
      },
      {
        favoritePerformersOnly: false,
        favoriteStudiosOnly: false,
        favoriteTagsOnly: false,
        providerKey: 'STASHDB',
      },
    );
    expect(stashFindScenesByStashIdMock).toHaveBeenCalledWith(
      'scene-14',
      {
        baseUrl: 'http://stash.local',
        apiKey: 'stash-secret',
      },
      {
        favoritePerformersOnly: false,
        favoriteStudiosOnly: false,
        favoriteTagsOnly: false,
        providerKey: 'STASHDB',
      },
    );
    expect(sceneStatusResolveForScenesMock).toHaveBeenCalledWith([
      'scene-13',
      'scene-14',
    ]);
    expect(result).toEqual({
      items: [
        expect.objectContaining({
          id: 'scene-13',
          requestable: false,
          status: { state: 'FAILED' },
        }),
        expect.objectContaining({
          id: 'scene-14',
          requestable: false,
          status: { state: 'DOWNLOADING' },
        }),
      ],
      message: null,
    });
  });

  it('returns a helpful message when a hybrid rail is missing StashDB or Stash config', async () => {
    jest.spyOn(service as never, 'disableLegacyHybridRails').mockResolvedValue(undefined);

    railStore.set(HomeRailKey.FAVORITE_STUDIOS, buildRail({ id: 'built-in-1', key: HomeRailKey.FAVORITE_STUDIOS, kind: HomeRailKind.BUILTIN, sortOrder: 0 }));
    railStore.set(HomeRailKey.FAVORITE_PERFORMERS, buildRail({ id: 'built-in-2', key: HomeRailKey.FAVORITE_PERFORMERS, kind: HomeRailKind.BUILTIN, sortOrder: 1 }));
    railStore.set(HomeRailKey.RECENTLY_ADDED_LIBRARY, buildStashRail({ id: 'built-in-3', key: HomeRailKey.RECENTLY_ADDED_LIBRARY, kind: HomeRailKind.BUILTIN, sortOrder: 2 }));
    railStore.set('custom-hybrid-4', buildHybridRail({
      id: 'custom-hybrid-4',
      key: null,
    }));

    catalogProviderService.getConfiguredCatalogProvider = jest
      .fn()
      .mockRejectedValue(new Error('catalog unavailable'));

    await expect(service.getRailContent('custom-hybrid-4')).resolves.toEqual({
      items: [],
      message:
        'Configure the catalog provider for this Stasharr instance to populate this hybrid rail.',
    });

    catalogProviderService.getConfiguredCatalogProvider = jest
      .fn()
      .mockResolvedValue({
        integrationType: 'STASHDB',
        providerKey: 'STASHDB',
        label: 'StashDB',
        baseUrl: 'http://stashdb.local/graphql',
        apiKey: 'stashdb-secret',
      });
    // No STASH integration in integrationStore → getRequiredStashConfig throws

    await expect(service.getRailContent('custom-hybrid-4')).resolves.toEqual({
      items: [],
      message:
        'Configure and enable your Stash integration to apply library matching.',
    });
  });

  it('searches indexed library tags and studios through the Home stash endpoints', async () => {
    librarySearchTagsMock.mockResolvedValue([{ id: 'tag-1', name: 'Archive' }]);
    librarySearchStudiosMock.mockResolvedValue([
      { id: 'studio-1', name: 'Pulse' },
    ]);

    await expect(service.searchStashTags('archive')).resolves.toEqual([
      { id: 'tag-1', name: 'Archive', description: null, aliases: [] },
    ]);
    await expect(service.searchStashStudios('pulse')).resolves.toEqual([
      { id: 'studio-1', name: 'Pulse', childStudios: [] },
    ]);
    expect(stashSearchTagsMock).not.toHaveBeenCalled();
    expect(stashSearchStudiosMock).not.toHaveBeenCalled();
  });
});
