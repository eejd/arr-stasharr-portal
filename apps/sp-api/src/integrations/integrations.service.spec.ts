import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import {
  integrationConfig,
  IntegrationType,
  RuntimeHealthServiceKey,
} from '../db/schema';
import { buildCatalogProviderSelectionConfig } from '../providers/catalog/catalog-provider.util';
import { StashAdapter } from '../providers/stash/stash.adapter';
import { StashdbAdapter } from '../providers/stashdb/stashdb.adapter';
import { WhisparrAdapter } from '../providers/whisparr/whisparr.adapter';
import { RuntimeHealthService } from '../runtime-health/runtime-health.service';
import { IntegrationsService } from './integrations.service';

function buildIntegrationRow(overrides: Record<string, unknown> = {}): Row {
  return {
    id: `id-${overrides.type ?? 'unknown'}`,
    type: 'STASH',
    enabled: true,
    name: null,
    baseUrl: null,
    apiKey: null,
    config: null,
    status: 'NOT_CONFIGURED',
    lastHealthyAt: null,
    lastErrorAt: null,
    lastErrorMessage: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function createDbMock(initialRows: Row[] = []) {
  // Use type as primary key since onConflictDoUpdate targets integrationConfig.type
  const store = new Map<string, Row>(
    initialRows.map((r) => [String(r.type), r]),
  );
  const tableMap = new Map([
    [integrationConfig, { store, primaryKey: (r: Row) => String(r.type) }],
  ]);
  const db = createMockDb(tableMap);
  return { dbService: { db } as unknown as DbService, store };
}

describe('IntegrationsService', () => {
  const stashTestConnection = jest.fn();
  const stashProbeConnection = jest.fn();
  const stashdbTestConnection = jest.fn();
  const stashdbProbeConnection = jest.fn();
  const whisparrTestConnection = jest.fn();
  const whisparrProbeConnection = jest.fn();
  const clearRuntimeHealth = jest.fn();
  const clearAllRuntimeHealth = jest.fn();
  const recordManualRecovery = jest.fn();
  const getRuntimeHealthSummary = jest.fn();

  const stashAdapter = {
    testConnection: stashTestConnection,
    probeConnection: stashProbeConnection,
  } as unknown as StashAdapter;

  const stashdbAdapter = {
    testConnection: stashdbTestConnection,
    probeConnection: stashdbProbeConnection,
  } as unknown as StashdbAdapter;

  const whisparrAdapter = {
    testConnection: whisparrTestConnection,
    probeConnection: whisparrProbeConnection,
  } as unknown as WhisparrAdapter;

  const runtimeHealthService = {
    clearService: clearRuntimeHealth,
    clearAllServices: clearAllRuntimeHealth,
    recordManualRecovery,
    getSummary: getRuntimeHealthSummary,
  } as unknown as RuntimeHealthService;

  let dbService: DbService;
  let store: Map<string, Row>;
  let service: IntegrationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    const mock = createDbMock();
    dbService = mock.dbService;
    store = mock.store;
    service = new IntegrationsService(
      dbService,
      stashAdapter,
      stashdbAdapter,
      whisparrAdapter,
      runtimeHealthService,
    );
  });

  it('resets a single integration to NOT_CONFIGURED with cleared config', async () => {
    const result = await service.reset(IntegrationType.STASH);

    expect(result.type).toBe(IntegrationType.STASH);
    expect(result.status).toBe('NOT_CONFIGURED');
    expect(result.baseUrl).toBeNull();
    expect(result.apiKey).toBeNull();
    expect(clearRuntimeHealth).toHaveBeenCalledWith(RuntimeHealthServiceKey.STASH);
  });

  it('resets all integrations and returns them sorted by type', async () => {
    const result = await service.resetAll();

    expect(clearAllRuntimeHealth).toHaveBeenCalledTimes(1);
    expect(result.map((integration) => integration.type)).toEqual([
      IntegrationType.FANSDB,
      IntegrationType.STASH,
      IntegrationType.STASHDB,
      IntegrationType.WHISPARR,
    ]);
    expect(result.every((r) => r.status === 'NOT_CONFIGURED')).toBe(true);
  });

  it('resets other catalog providers when saving the chosen catalog integration', async () => {
    // Pre-populate: FANSDB already configured as catalog provider
    store.set(IntegrationType.FANSDB, buildIntegrationRow({
      type: IntegrationType.FANSDB,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://fansdb.old/graphql',
      config: buildCatalogProviderSelectionConfig(),
    }));
    store.set(IntegrationType.STASHDB, buildIntegrationRow({
      type: IntegrationType.STASHDB,
      enabled: false,
      status: 'CONFIGURED',
      baseUrl: 'http://stashdb.old/graphql',
      config: null,
    }));

    const result = await service.upsert(IntegrationType.FANSDB, {
      baseUrl: 'http://fansdb.local/graphql',
    });

    expect(result.type).toBe(IntegrationType.FANSDB);
    expect(result.enabled).toBe(true);
    expect(result.baseUrl).toBe('http://fansdb.local/graphql');

    // STASHDB should have been reset
    const stashdbRow = store.get(IntegrationType.STASHDB);
    expect(stashdbRow?.status).toBe('NOT_CONFIGURED');
    expect(stashdbRow?.baseUrl).toBeNull();

    expect(clearRuntimeHealth).toHaveBeenCalledWith(RuntimeHealthServiceKey.CATALOG);
  });

  it('preserves the stored API key when saving without a new one and clears readiness on connection changes', async () => {
    store.set(IntegrationType.STASH, buildIntegrationRow({
      type: IntegrationType.STASH,
      enabled: true,
      name: 'Local Stash',
      baseUrl: 'http://stash.old',
      apiKey: 'existing-token',
      status: 'CONFIGURED',
      lastHealthyAt: new Date('2026-04-01T00:00:00.000Z'),
    }));

    const result = await service.upsert(IntegrationType.STASH, {
      baseUrl: 'http://stash.new',
    });

    expect(result.apiKey).toBe('existing-token');
    expect(result.baseUrl).toBe('http://stash.new');
    expect(result.status).toBe('NOT_CONFIGURED');
    expect(result.lastHealthyAt).toBeNull();
    expect(clearRuntimeHealth).toHaveBeenCalledWith(RuntimeHealthServiceKey.STASH);
  });

  it('preserves runtime health when saving without a material connection change', async () => {
    store.set(IntegrationType.STASH, buildIntegrationRow({
      type: IntegrationType.STASH,
      enabled: true,
      name: 'Local Stash',
      baseUrl: 'http://stash.local',
      apiKey: 'existing-token',
      status: 'CONFIGURED',
      lastHealthyAt: new Date('2026-04-01T00:00:00.000Z'),
    }));

    await service.upsert(IntegrationType.STASH, {
      name: 'Renamed Stash',
    });

    expect(clearRuntimeHealth).not.toHaveBeenCalled();
  });

  it('rejects configuring a different catalog provider until catalog setup is reset', async () => {
    store.set(IntegrationType.FANSDB, buildIntegrationRow({
      type: IntegrationType.FANSDB,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://fansdb.local/graphql',
      config: buildCatalogProviderSelectionConfig(),
    }));

    await expect(
      service.upsert(IntegrationType.STASHDB, {
        baseUrl: 'http://stashdb.local/graphql',
      }),
    ).rejects.toThrow(
      'This Stasharr instance is configured for FansDB. Reset catalog setup before configuring StashDB.',
    );

    // STASHDB should not have been modified
    expect(store.has(IntegrationType.STASHDB)).toBe(false);
  });

  it('resets both catalog providers when clearing one provider choice', async () => {
    store.set(IntegrationType.FANSDB, buildIntegrationRow({
      type: IntegrationType.FANSDB,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://fansdb.local/graphql',
      config: buildCatalogProviderSelectionConfig(),
    }));
    store.set(IntegrationType.STASHDB, buildIntegrationRow({
      type: IntegrationType.STASHDB,
      enabled: true,
      status: 'NOT_CONFIGURED',
      baseUrl: null,
    }));

    const result = await service.reset(IntegrationType.FANSDB);

    expect(clearRuntimeHealth).toHaveBeenCalledWith(RuntimeHealthServiceKey.CATALOG);
    expect(result.type).toBe(IntegrationType.FANSDB);
    expect(result.status).toBe('NOT_CONFIGURED');

    // Both catalog providers should be reset
    const fansdbRow = store.get(IntegrationType.FANSDB);
    const stashdbRow = store.get(IntegrationType.STASHDB);
    expect(fansdbRow?.status).toBe('NOT_CONFIGURED');
    expect(stashdbRow?.status).toBe('NOT_CONFIGURED');
  });

  it('tests stash integration and stores success metadata', async () => {
    store.set(IntegrationType.STASH, buildIntegrationRow({
      type: IntegrationType.STASH,
      enabled: true,
      name: 'Local Stash',
      baseUrl: 'http://stash.local',
      apiKey: 'token',
    }));
    stashTestConnection.mockResolvedValue(undefined);

    const result = await service.testIntegration(IntegrationType.STASH, {});

    expect(result.type).toBe(IntegrationType.STASH);
    expect(result.status).toBe('CONFIGURED');

    expect(stashTestConnection).toHaveBeenCalledWith({
      baseUrl: 'http://stash.local',
      apiKey: 'token',
    });

    const savedRow = store.get(IntegrationType.STASH);
    expect(savedRow?.status).toBe('CONFIGURED');
    expect(savedRow?.lastHealthyAt).toBeInstanceOf(Date);
    expect(savedRow?.lastErrorAt).toBeNull();
    expect(savedRow?.lastErrorMessage).toBeNull();
    expect(recordManualRecovery).toHaveBeenCalledWith(RuntimeHealthServiceKey.STASH);
  });

  it('persists the config that was tested when the test succeeds', async () => {
    store.set(IntegrationType.STASH, buildIntegrationRow({
      type: IntegrationType.STASH,
      enabled: true,
      name: 'Local Stash',
      baseUrl: 'http://stash.old',
      apiKey: 'old-token',
      status: 'ERROR',
      lastErrorAt: new Date('2026-03-31T00:00:00.000Z'),
      lastErrorMessage: 'bad credentials',
    }));
    stashTestConnection.mockResolvedValue(undefined);

    await service.testIntegration(IntegrationType.STASH, {
      baseUrl: 'http://stash.new',
      apiKey: 'new-token',
    });

    expect(stashTestConnection).toHaveBeenCalledWith({
      baseUrl: 'http://stash.new',
      apiKey: 'new-token',
    });

    const savedRow = store.get(IntegrationType.STASH);
    expect(savedRow?.baseUrl).toBe('http://stash.new');
    expect(savedRow?.apiKey).toBe('new-token');
    expect(savedRow?.status).toBe('CONFIGURED');
    expect(recordManualRecovery).toHaveBeenCalledWith(RuntimeHealthServiceKey.STASH);
  });

  it('marks the catalog runtime service healthy after a successful catalog repair test', async () => {
    stashdbTestConnection.mockResolvedValue(undefined);

    const result = await service.testIntegration(IntegrationType.STASHDB, {
      baseUrl: 'http://stashdb.local/graphql',
    });

    expect(result.status).toBe('CONFIGURED');
    expect(recordManualRecovery).toHaveBeenCalledWith(RuntimeHealthServiceKey.CATALOG);
  });

  it('rejects testing a different catalog provider until catalog setup is reset', async () => {
    store.set(IntegrationType.FANSDB, buildIntegrationRow({
      type: IntegrationType.FANSDB,
      enabled: true,
      status: 'ERROR',
      baseUrl: 'http://fansdb.local/graphql',
      config: buildCatalogProviderSelectionConfig(),
    }));

    await expect(
      service.testIntegration(IntegrationType.STASHDB, {
        baseUrl: 'http://stashdb.local/graphql',
      }),
    ).rejects.toThrow(
      'This Stasharr instance is configured for FansDB. Reset catalog setup before configuring StashDB.',
    );

    expect(stashdbTestConnection).not.toHaveBeenCalled();
  });

  it('stores error metadata when integration test fails', async () => {
    store.set(IntegrationType.WHISPARR, buildIntegrationRow({
      type: IntegrationType.WHISPARR,
      enabled: true,
      baseUrl: 'http://whisparr.old',
      apiKey: 'old-token',
    }));
    whisparrTestConnection.mockRejectedValue(new Error('bad credentials'));

    const result = await service.testIntegration(IntegrationType.WHISPARR, {
      baseUrl: 'http://whisparr.local',
      apiKey: 'token',
    });

    expect(result.type).toBe(IntegrationType.WHISPARR);
    expect(result.status).toBe('ERROR');
    expect(result.lastErrorMessage).toBe('bad credentials');

    const savedRow = store.get(IntegrationType.WHISPARR);
    expect(savedRow?.baseUrl).toBe('http://whisparr.local');
    expect(savedRow?.apiKey).toBe('token');
    expect(savedRow?.status).toBe('ERROR');
    expect(savedRow?.lastHealthyAt).toBeNull();
    expect(savedRow?.lastErrorAt).toBeInstanceOf(Date);
    expect(savedRow?.lastErrorMessage).toBe('bad credentials');
    expect(clearRuntimeHealth).toHaveBeenCalledWith(RuntimeHealthServiceKey.WHISPARR);
    expect(recordManualRecovery).not.toHaveBeenCalled();
  });

  it('actively probes configured runtime integrations and returns the refreshed summary', async () => {
    store.set(IntegrationType.STASH, buildIntegrationRow({
      type: IntegrationType.STASH,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://stash.local',
      apiKey: 'stash-token',
      lastHealthyAt: new Date('2026-04-01T00:00:00.000Z'),
    }));
    store.set(IntegrationType.STASHDB, buildIntegrationRow({
      type: IntegrationType.STASHDB,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://stashdb.local/graphql',
      apiKey: null,
      lastHealthyAt: new Date('2026-04-01T00:00:00.000Z'),
      config: buildCatalogProviderSelectionConfig(),
    }));
    store.set(IntegrationType.FANSDB, buildIntegrationRow({
      type: IntegrationType.FANSDB,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://fansdb.local/graphql',
      apiKey: null,
      lastHealthyAt: new Date('2026-04-01T00:00:00.000Z'),
      config: null,
    }));
    store.set(IntegrationType.WHISPARR, buildIntegrationRow({
      type: IntegrationType.WHISPARR,
      enabled: true,
      status: 'CONFIGURED',
      baseUrl: 'http://whisparr.local',
      apiKey: 'whisparr-token',
      lastHealthyAt: new Date('2026-04-01T00:00:00.000Z'),
    }));

    stashProbeConnection.mockResolvedValue(undefined);
    stashdbProbeConnection.mockResolvedValue(undefined);
    whisparrProbeConnection.mockRejectedValue(new Error('Whisparr offline'));
    getRuntimeHealthSummary.mockResolvedValue({
      degraded: true,
      failureThreshold: 2,
      services: {
        catalog: {
          service: RuntimeHealthServiceKey.CATALOG,
          status: 'HEALTHY',
          degraded: false,
          consecutiveFailures: 0,
          lastHealthyAt: null,
          lastFailureAt: null,
          lastErrorMessage: null,
          degradedAt: null,
        },
        stash: {
          service: RuntimeHealthServiceKey.STASH,
          status: 'HEALTHY',
          degraded: false,
          consecutiveFailures: 0,
          lastHealthyAt: null,
          lastFailureAt: null,
          lastErrorMessage: null,
          degradedAt: null,
        },
        whisparr: {
          service: RuntimeHealthServiceKey.WHISPARR,
          status: 'DEGRADED',
          degraded: true,
          consecutiveFailures: 2,
          lastHealthyAt: null,
          lastFailureAt: '2026-04-02T00:00:00.000Z',
          lastErrorMessage: 'Whisparr offline',
          degradedAt: '2026-04-02T00:00:00.000Z',
        },
      },
    });

    await expect(service.refreshRuntimeHealth()).resolves.toMatchObject({
      degraded: true,
      services: {
        whisparr: {
          degraded: true,
          lastErrorMessage: 'Whisparr offline',
        },
      },
    });

    expect(stashProbeConnection).toHaveBeenCalledWith({
      baseUrl: 'http://stash.local',
      apiKey: 'stash-token',
    });
    expect(stashdbProbeConnection).toHaveBeenCalledWith({
      baseUrl: 'http://stashdb.local/graphql',
      apiKey: null,
    });
    expect(whisparrProbeConnection).toHaveBeenCalledWith({
      baseUrl: 'http://whisparr.local',
      apiKey: 'whisparr-token',
    });
    expect(getRuntimeHealthSummary).toHaveBeenCalledTimes(1);
  });
});
