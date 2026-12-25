import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import { syncState, SyncJobStatus } from '../db/schema';
import { SyncStateService } from './sync-state.service';

function createDbMock(initialRows: Row[] = []) {
  const syncStateStore = new Map<string, Row>(
    initialRows.map((row) => [String(row.jobName), row]),
  );

  const tableMap = new Map([
    [syncState, { store: syncStateStore, primaryKey: (r: Row) => String(r.jobName) }],
  ]);

  const db = createMockDb(tableMap);
  return { dbService: { db } as unknown as DbService, syncStateStore };
}

describe('SyncStateService', () => {
  let service: SyncStateService;
  let dbService: DbService;

  beforeEach(() => {
    const mock = createDbMock();
    dbService = mock.dbService;
    jest.clearAllMocks();
    service = new SyncStateService(dbService);
  });

  it('prevents concurrent runs of the same job lease', async () => {
    let releaseFirstRun!: () => void;
    const firstRunBlocker = new Promise<void>((resolve) => {
      releaseFirstRun = resolve;
    });
    const firstRun = service.runWithLease(
      {
        jobName: 'queue-sync',
        leaseMs: 60_000,
      },
      async () => {
        await firstRunBlocker;
        return 'first';
      },
    );
    await Promise.resolve();

    const secondRun = await service.runWithLease(
      {
        jobName: 'queue-sync',
        leaseMs: 60_000,
      },
      async () => 'second',
    );

    expect(secondRun).toBeNull();

    releaseFirstRun();
    await expect(firstRun).resolves.toBe('first');
    await expect(service.listStates()).resolves.toEqual([
      expect.objectContaining({
        jobName: 'queue-sync',
        status: SyncJobStatus.SUCCEEDED,
      }),
    ]);
  });

  it('records success for standalone sync markers without an acquired lease row', async () => {
    await service.recordSuccess('request-sync', {
      processedCount: 4,
      updatedCount: 2,
      durationMs: 150,
      runReason: 'manual',
    });

    await expect(service.listStates()).resolves.toEqual([
      expect.objectContaining({
        jobName: 'request-sync',
        status: SyncJobStatus.SUCCEEDED,
        lastProcessedCount: 4,
        lastUpdatedCount: 2,
        lastDurationMs: 150,
        lastRunReason: 'manual',
      }),
    ]);
  });

  it('records duration, counts, and reason from leased runs', async () => {
    await service.runWithLease(
      {
        jobName: 'movie-sync',
        leaseMs: 60_000,
        onSuccess: (_result, context) => ({
          processedCount: 10,
          updatedCount: 3,
          durationMs: context.durationMs,
          runReason: 'interval',
          cursor: 'scene-10',
        }),
      },
      async () => 'ok',
    );

    await expect(service.listStates()).resolves.toEqual([
      expect.objectContaining({
        jobName: 'movie-sync',
        status: SyncJobStatus.SUCCEEDED,
        lastProcessedCount: 10,
        lastUpdatedCount: 3,
        lastRunReason: 'interval',
        cursor: 'scene-10',
      }),
    ]);
  });
});
