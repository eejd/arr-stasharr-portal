import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import {
  IntegrationStatus,
  IntegrationType,
  RequestStatus,
  request as requestTable,
} from '../db/schema';
import { IndexingService } from '../indexing/indexing.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { CatalogProviderService } from '../providers/catalog/catalog-provider.service';
import { StashAdapter } from '../providers/stash/stash.adapter';
import { WhisparrAdapter } from '../providers/whisparr/whisparr.adapter';
import { SceneStatusService } from './scene-status.service';

function createDbMock(requestRows: Row[] = []) {
  const requestStore = new Map<string, Row>(
    requestRows.map((row) => [String(row.stashId), row]),
  );

  const tableMap = new Map([
    [requestTable, { store: requestStore, primaryKey: (r: Row) => String(r.stashId) }],
  ]);

  const db = createMockDb(tableMap);
  return { dbService: { db } as unknown as DbService, requestStore };
}

describe('SceneStatusService', () => {
  const findOneMock = jest.fn();
  const findMovieByStashIdMock = jest.fn();
  const getQueueSnapshotMock = jest.fn();
  const findScenesByStashIdMock = jest.fn();
  const getFreshSceneIndexRowsMock = jest.fn();
  const canResolveUnknownScenesAsNotRequestedMock = jest.fn();
  const toSceneStatusMock = jest.fn();

  const indexingService = {
    getFreshSceneIndexRows: getFreshSceneIndexRowsMock,
    canResolveUnknownScenesAsNotRequested:
      canResolveUnknownScenesAsNotRequestedMock,
    toSceneStatus: toSceneStatusMock,
  } as unknown as IndexingService;

  const integrationsService = {
    findOne: findOneMock,
  } as unknown as IntegrationsService;
  const catalogProviderService = {
    getConfiguredCatalogProviderOrNull: jest.fn(),
  } as unknown as CatalogProviderService;

  const stashAdapter = {
    findScenesByStashId: findScenesByStashIdMock,
  } as unknown as StashAdapter;

  const whisparrAdapter = {
    findMovieByStashId: findMovieByStashIdMock,
    getQueueSnapshot: getQueueSnapshotMock,
  } as unknown as WhisparrAdapter;

  const configuredWhisparrIntegration = {
    enabled: true,
    status: IntegrationStatus.CONFIGURED,
    baseUrl: 'http://whisparr.local',
    apiKey: 'whisparr-key',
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

  let service: SceneStatusService;
  let dbService: DbService;

  beforeEach(() => {
    const mock = createDbMock();
    dbService = mock.dbService;
    jest.clearAllMocks();
    service = new SceneStatusService(
      indexingService,
      dbService,
      integrationsService,
      catalogProviderService,
      stashAdapter,
      whisparrAdapter,
    );

    findOneMock.mockImplementation((type: IntegrationType) => {
      if (type === IntegrationType.WHISPARR) {
        return Promise.resolve(configuredWhisparrIntegration);
      }

      if (type === IntegrationType.STASH) {
        return Promise.resolve(configuredStashIntegration);
      }

      return Promise.reject(new Error(`Unexpected integration type: ${type}`));
    });
    catalogProviderService.getConfiguredCatalogProviderOrNull = jest
      .fn()
      .mockResolvedValue({
        integrationType: 'STASHDB',
        providerKey: 'STASHDB',
        label: 'StashDB',
        baseUrl: configuredStashdbIntegration.baseUrl,
        apiKey: configuredStashdbIntegration.apiKey,
      });
    findScenesByStashIdMock.mockResolvedValue([]);
    findMovieByStashIdMock.mockResolvedValue(null);
    getQueueSnapshotMock.mockResolvedValue([]);
    getFreshSceneIndexRowsMock.mockResolvedValue(new Map());
    canResolveUnknownScenesAsNotRequestedMock.mockResolvedValue(false);
    toSceneStatusMock.mockImplementation(
      (row: { computedLifecycle: string }) => ({
        state: row.computedLifecycle,
      }),
    );
  });

  describe('resolveForScene', () => {
    it('returns NOT_REQUESTED when id is empty', async () => {
      await expect(service.resolveForScene('  ')).resolves.toEqual({
        state: 'NOT_REQUESTED',
      });
      expect(findScenesByStashIdMock).not.toHaveBeenCalled();
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
    });

    it('returns NOT_REQUESTED when no request, no Whisparr movie, and no Stash copy exist', async () => {
      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'NOT_REQUESTED',
      });
    });

    it('returns a fresh indexed lifecycle without provider lookups', async () => {
      getFreshSceneIndexRowsMock.mockResolvedValue(
        new Map([
          [
            'scene-1',
            {
              stashId: 'scene-1',
              computedLifecycle: 'DOWNLOADING',
            },
          ],
        ]),
      );

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'DOWNLOADING',
      });
      expect(findScenesByStashIdMock).not.toHaveBeenCalled();
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
      expect(getQueueSnapshotMock).not.toHaveBeenCalled();
    });

    it('returns NOT_REQUESTED without remote fallback when the evidence index is fresh and comprehensive', async () => {
      canResolveUnknownScenesAsNotRequestedMock.mockResolvedValue(true);

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'NOT_REQUESTED',
      });
      expect(findScenesByStashIdMock).not.toHaveBeenCalled();
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
      expect(getQueueSnapshotMock).not.toHaveBeenCalled();
    });

    it('returns REQUESTED when a fallback Request row exists without Whisparr evidence yet', async () => {
      // Re-create service with a request row in the store
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.REQUESTED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'REQUESTED',
      });
    });

    it('returns FAILED when the fallback Request row failed and no stronger live state exists', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.FAILED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'FAILED',
      });
    });

    it('returns REQUESTED when Whisparr knows the scene but acquisition has not started', async () => {
      findMovieByStashIdMock.mockResolvedValue({
        movieId: 101,
        stashId: 'scene-1',
        hasFile: false,
      });

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'REQUESTED',
      });
    });

    it('returns DOWNLOADING when a failed fallback row is overridden by an active Whisparr download', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.FAILED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      findMovieByStashIdMock.mockResolvedValue({
        movieId: 101,
        stashId: 'scene-1',
        hasFile: false,
      });
      getQueueSnapshotMock.mockResolvedValue([
        {
          movieId: 101,
          status: 'downloading',
          trackedDownloadState: 'Downloading',
          trackedDownloadStatus: 'Ok',
          errorMessage: null,
        },
      ]);

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'DOWNLOADING',
      });
    });

    it('returns FAILED when Whisparr queue status reports an operational problem', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.REQUESTED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      findMovieByStashIdMock.mockResolvedValue({
        movieId: 101,
        stashId: 'scene-1',
        hasFile: false,
      });
      getQueueSnapshotMock.mockResolvedValue([
        {
          movieId: 101,
          status: 'warning',
          trackedDownloadState: 'Downloading',
          trackedDownloadStatus: 'Ok',
          errorMessage: 'The download is stalled with no connections',
        },
      ]);

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'FAILED',
      });
    });

    it('returns IMPORT_PENDING when a failed fallback row is overridden by Whisparr file/import state', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.FAILED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      findMovieByStashIdMock.mockResolvedValue({
        movieId: 101,
        stashId: 'scene-1',
        hasFile: true,
      });

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'IMPORT_PENDING',
      });
    });

    it('returns AVAILABLE when a failed fallback row is overridden by Stash availability', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.FAILED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      findScenesByStashIdMock.mockResolvedValue([
        {
          id: 'local-1',
          width: 1920,
          height: 1080,
          viewUrl: 'http://stash.local/scenes/local-1',
          label: '1080p',
        },
      ]);

      await expect(service.resolveForScene('scene-1')).resolves.toEqual({
        state: 'AVAILABLE',
      });
      expect(findScenesByStashIdMock).toHaveBeenCalledWith(
        'scene-1',
        {
          baseUrl: 'http://stash.local',
          apiKey: 'stash-key',
        },
        {
          providerKey: 'STASHDB',
        },
      );
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
      expect(getQueueSnapshotMock).not.toHaveBeenCalled();
    });
  });

  describe('resolveForScenes', () => {
    it('returns empty map for no ids', async () => {
      await expect(service.resolveForScenes([])).resolves.toEqual(new Map());
      expect(findScenesByStashIdMock).not.toHaveBeenCalled();
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
    });

    it('applies lifecycle precedence across fallback rows, Whisparr, and Stash', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.REQUESTED, updatedAt: new Date() },
        { stashId: 'scene-5', status: RequestStatus.FAILED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      findScenesByStashIdMock.mockImplementation((stashId: string) =>
        Promise.resolve(
          stashId === 'scene-4'
            ? [
                {
                  id: 'local-4',
                  width: 1920,
                  height: 1080,
                  viewUrl: 'http://stash.local/scenes/local-4',
                  label: '1080p',
                },
              ]
            : [],
        ),
      );
      getQueueSnapshotMock.mockResolvedValue([
        {
          movieId: 102,
          status: 'downloading',
          trackedDownloadState: 'Downloading',
          trackedDownloadStatus: 'Ok',
          errorMessage: null,
        },
      ]);
      findMovieByStashIdMock.mockImplementation((stashId: string) => {
        if (stashId === 'scene-2') {
          return Promise.resolve({
            movieId: 102,
            stashId,
            hasFile: false,
          });
        }

        if (stashId === 'scene-3') {
          return Promise.resolve({
            movieId: 103,
            stashId,
            hasFile: true,
          });
        }

        return Promise.resolve(null);
      });

      const result = await service.resolveForScenes([
        'scene-1',
        'scene-2',
        'scene-3',
        'scene-4',
        'scene-5',
      ]);

      expect(getQueueSnapshotMock).toHaveBeenCalledTimes(1);
      expect(findMovieByStashIdMock).toHaveBeenCalledTimes(4);
      expect(findMovieByStashIdMock).not.toHaveBeenCalledWith(
        'scene-4',
        configuredWhisparrIntegration,
      );
      expect(result.get('scene-1')).toEqual({ state: 'REQUESTED' });
      expect(result.get('scene-2')).toEqual({ state: 'DOWNLOADING' });
      expect(result.get('scene-3')).toEqual({ state: 'IMPORT_PENDING' });
      expect(result.get('scene-4')).toEqual({ state: 'AVAILABLE' });
      expect(result.get('scene-5')).toEqual({ state: 'FAILED' });
    });

    it('reuses indexed statuses before falling back to remote resolution', async () => {
      getFreshSceneIndexRowsMock.mockResolvedValue(
        new Map([
          [
            'scene-1',
            {
              stashId: 'scene-1',
              computedLifecycle: 'AVAILABLE',
            },
          ],
        ]),
      );
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-2', status: RequestStatus.REQUESTED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );

      const result = await service.resolveForScenes(['scene-1', 'scene-2']);

      expect(result).toEqual(
        new Map([
          ['scene-1', { state: 'AVAILABLE' }],
          ['scene-2', { state: 'REQUESTED' }],
        ]),
      );
      expect(findScenesByStashIdMock).toHaveBeenCalledTimes(1);
    });

    it('returns NOT_REQUESTED for unresolved scenes without provider fanout when the evidence index is fresh', async () => {
      getFreshSceneIndexRowsMock.mockResolvedValue(
        new Map([
          [
            'scene-1',
            {
              stashId: 'scene-1',
              computedLifecycle: 'AVAILABLE',
            },
          ],
        ]),
      );
      canResolveUnknownScenesAsNotRequestedMock.mockResolvedValue(true);

      const result = await service.resolveForScenes(['scene-1', 'scene-2']);

      expect(result).toEqual(
        new Map([
          ['scene-1', { state: 'AVAILABLE' }],
          ['scene-2', { state: 'NOT_REQUESTED' }],
        ]),
      );
      expect(findScenesByStashIdMock).not.toHaveBeenCalled();
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
      expect(getQueueSnapshotMock).not.toHaveBeenCalled();
    });

    it('uses queue status as the batch classifier for stalled/problem downloads', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.REQUESTED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      getQueueSnapshotMock.mockResolvedValue([
        {
          movieId: 201,
          status: 'warning',
          trackedDownloadState: 'Downloading',
          trackedDownloadStatus: 'Ok',
          errorMessage: 'The download is stalled with no connections',
        },
        {
          movieId: 202,
          status: 'completed',
          trackedDownloadState: 'Downloading',
          trackedDownloadStatus: 'Ok',
          errorMessage: null,
        },
      ]);
      findMovieByStashIdMock.mockImplementation((stashId: string) => {
        if (stashId === 'scene-2') {
          return Promise.resolve({
            movieId: 201,
            stashId,
            hasFile: false,
          });
        }

        if (stashId === 'scene-3') {
          return Promise.resolve({
            movieId: 202,
            stashId,
            hasFile: false,
          });
        }

        return Promise.resolve(null);
      });

      const result = await service.resolveForScenes([
        'scene-1',
        'scene-2',
        'scene-3',
      ]);

      expect(result.get('scene-1')).toEqual({ state: 'REQUESTED' });
      expect(result.get('scene-2')).toEqual({ state: 'FAILED' });
      expect(result.get('scene-3')).toEqual({ state: 'IMPORT_PENDING' });
    });

    it('keeps fallback-plus-stash resolution when Whisparr queue fetch fails', async () => {
      const { dbService: db2 } = createDbMock([
        { stashId: 'scene-1', status: RequestStatus.FAILED, updatedAt: new Date() },
      ]);
      service = new SceneStatusService(
        indexingService,
        db2,
        integrationsService,
        catalogProviderService,
        stashAdapter,
        whisparrAdapter,
      );
      getQueueSnapshotMock.mockRejectedValue(new Error('provider failed'));

      const result = await service.resolveForScenes(['scene-1', 'scene-2']);

      expect(result.get('scene-1')).toEqual({ state: 'FAILED' });
      expect(result.get('scene-2')).toEqual({ state: 'NOT_REQUESTED' });
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
    });

    it('reuses cached Stash availability results across repeated lookups within the ttl window', async () => {
      findScenesByStashIdMock.mockResolvedValue([
        {
          id: 'local-1',
          width: 1920,
          height: 1080,
          viewUrl: 'http://stash.local/scenes/local-1',
          label: '1080p',
        },
      ]);

      await service.resolveForScenes(['scene-1']);
      await service.resolveForScenes(['scene-1']);

      expect(findScenesByStashIdMock).toHaveBeenCalledTimes(1);
      expect(findMovieByStashIdMock).not.toHaveBeenCalled();
    });
  });
});
