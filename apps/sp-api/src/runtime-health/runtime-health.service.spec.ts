import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import {
  runtimeIntegrationHealth,
  RuntimeHealthServiceKey,
  RuntimeHealthStatus,
} from '../db/schema';
import { RuntimeHealthService } from './runtime-health.service';

function createDbMock(initialRows: Row[] = []) {
  const healthStore = new Map<string, Row>(
    initialRows.map((row) => [String(row.service), row]),
  );

  const tableMap = new Map([
    [
      runtimeIntegrationHealth,
      { store: healthStore, primaryKey: (r: Row) => String(r.service) },
    ],
  ]);

  const db = createMockDb(tableMap);
  return { dbService: { db } as unknown as DbService, healthStore };
}

describe('RuntimeHealthService', () => {
  let service: RuntimeHealthService;
  let dbService: DbService;

  beforeEach(() => {
    const mock = createDbMock();
    dbService = mock.dbService;
    jest.clearAllMocks();
    service = new RuntimeHealthService(dbService);
  });

  it('requires two consecutive failures before marking a service degraded', async () => {
    await service.recordFailure(RuntimeHealthServiceKey.WHISPARR, new Error('timeout'));

    let summary = await service.getSummary();
    expect(summary.degraded).toBe(false);
    expect(summary.services.whisparr.degraded).toBe(false);
    expect(summary.services.whisparr.consecutiveFailures).toBe(1);

    await service.recordFailure(RuntimeHealthServiceKey.WHISPARR, new Error('timeout'));

    summary = await service.getSummary();
    expect(summary.degraded).toBe(true);
    expect(summary.services.whisparr.degraded).toBe(true);
    expect(summary.services.whisparr.status).toBe(RuntimeHealthStatus.DEGRADED);
    expect(summary.services.whisparr.consecutiveFailures).toBe(2);
    expect(summary.services.whisparr.lastErrorMessage).toBe('timeout');
  });

  it('clears degraded state on the first confirmed success', async () => {
    await service.recordFailure(RuntimeHealthServiceKey.STASH, new Error('timeout'));
    await service.recordFailure(RuntimeHealthServiceKey.STASH, new Error('timeout'));

    await service.recordSuccess(RuntimeHealthServiceKey.STASH);

    const summary = await service.getSummary();
    expect(summary.degraded).toBe(false);
    expect(summary.services.stash.degraded).toBe(false);
    expect(summary.services.stash.status).toBe(RuntimeHealthStatus.HEALTHY);
    expect(summary.services.stash.consecutiveFailures).toBe(0);
    expect(summary.services.stash.lastHealthyAt).not.toBeNull();
    expect(summary.services.stash.lastFailureAt).not.toBeNull();
    expect(summary.services.stash.lastErrorMessage).toBe('timeout');
  });

  it('throttles repeated degraded writes for the same error message', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-04-02T00:00:00.000Z'));

    await service.recordFailure(RuntimeHealthServiceKey.CATALOG, new Error('catalog down'));
    await service.recordFailure(RuntimeHealthServiceKey.CATALOG, new Error('catalog down'));

    // Spy on db.insert to count upsert calls after degraded
    const insertSpy = jest.spyOn(dbService.db, 'insert');
    const upsertCountAfterDegrade = insertSpy.mock.calls.length;

    jest.setSystemTime(new Date('2026-04-02T00:00:10.000Z'));
    await service.recordFailure(RuntimeHealthServiceKey.CATALOG, new Error('catalog down'));

    // Should not have called insert again (throttled)
    expect(insertSpy.mock.calls.length).toBe(upsertCountAfterDegrade);

    jest.useRealTimers();
  });

  it('records manual recovery even without prior runtime history', async () => {
    await service.recordManualRecovery(RuntimeHealthServiceKey.CATALOG);

    const summary = await service.getSummary();
    expect(summary.degraded).toBe(false);
    expect(summary.services.catalog.degraded).toBe(false);
    expect(summary.services.catalog.status).toBe(RuntimeHealthStatus.HEALTHY);
    expect(summary.services.catalog.lastHealthyAt).not.toBeNull();
  });

  it('clears runtime health for a single service', async () => {
    await service.recordFailure(RuntimeHealthServiceKey.WHISPARR, new Error('timeout'));
    await service.recordFailure(RuntimeHealthServiceKey.WHISPARR, new Error('timeout'));

    await service.clearService(RuntimeHealthServiceKey.WHISPARR);

    const summary = await service.getSummary();
    expect(summary.degraded).toBe(false);
    expect(summary.services.whisparr.degraded).toBe(false);
    expect(summary.services.whisparr.consecutiveFailures).toBe(0);
  });

  it('clears runtime health for all tracked services', async () => {
    await service.recordFailure(RuntimeHealthServiceKey.CATALOG, new Error('catalog down'));
    await service.recordFailure(RuntimeHealthServiceKey.CATALOG, new Error('catalog down'));
    await service.recordFailure(RuntimeHealthServiceKey.STASH, new Error('stash down'));
    await service.recordFailure(RuntimeHealthServiceKey.STASH, new Error('stash down'));

    await service.clearAllServices();

    const summary = await service.getSummary();
    expect(summary.degraded).toBe(false);
    expect(summary.services.catalog.degraded).toBe(false);
    expect(summary.services.stash.degraded).toBe(false);
    expect(summary.services.whisparr.degraded).toBe(false);
  });

  it('returns healthy defaults for services without runtime health history', async () => {
    const summary = await service.getSummary();

    expect(summary.degraded).toBe(false);
    expect(summary.failureThreshold).toBe(2);
    expect(summary.services.catalog.degraded).toBe(false);
    expect(summary.services.stash.degraded).toBe(false);
    expect(summary.services.whisparr.degraded).toBe(false);
  });
});
