import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import { integrationConfig } from '../db/schema';
import { StashAdapter } from '../providers/stash/stash.adapter';
import { MediaService } from './media.service';

function createDbMock(integrationRows: Row[] = []) {
  const integrationStore = new Map<string, Row>(
    integrationRows.map((row) => [String(row.type), row]),
  );

  const tableMap = new Map([
    [integrationConfig, { store: integrationStore, primaryKey: (r: Row) => String(r.type) }],
  ]);

  const db = createMockDb(tableMap);
  return { dbService: { db } as unknown as DbService, integrationStore };
}

describe('MediaService', () => {
  const openSceneScreenshotMock = jest.fn();
  const openStudioLogoMock = jest.fn();

  const stashAdapter = {
    openSceneScreenshot: openSceneScreenshotMock,
    openStudioLogo: openStudioLogoMock,
  } as unknown as StashAdapter;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns a proxied scene screenshot using stash integration credentials', async () => {
    const { dbService } = createDbMock([
      {
        type: 'STASH',
        enabled: true,
        status: 'CONFIGURED',
        baseUrl: 'http://stash.local',
        apiKey: 'secret',
      },
    ]);
    const body = Buffer.from([1, 2, 3]);
    openSceneScreenshotMock.mockResolvedValue({
      body,
      contentType: 'image/jpeg',
      contentLength: '128',
      cacheControl: 'public, max-age=300',
    });

    const service = new MediaService(dbService, stashAdapter);
    const result = await service.getStashSceneScreenshot('411');

    expect(openSceneScreenshotMock).toHaveBeenCalledWith('411', {
      baseUrl: 'http://stash.local',
      apiKey: 'secret',
    });
    expect(result).toEqual({
      body,
      contentType: 'image/jpeg',
      contentLength: '128',
      cacheControl: 'public, max-age=300',
    });
  });

  it('returns a proxied studio logo using stash integration credentials', async () => {
    const { dbService } = createDbMock([
      {
        type: 'STASH',
        enabled: true,
        status: 'CONFIGURED',
        baseUrl: 'http://stash.local/base',
        apiKey: null,
      },
    ]);
    const body = Buffer.from([4, 5, 6]);
    openStudioLogoMock.mockResolvedValue({
      body,
      contentType: 'image/png',
      contentLength: null,
      cacheControl: null,
    });

    const service = new MediaService(dbService, stashAdapter);
    const result = await service.getStashStudioLogo('studio-1');

    expect(openStudioLogoMock).toHaveBeenCalledWith('studio-1', {
      baseUrl: 'http://stash.local/base',
      apiKey: null,
    });
    expect(result.contentType).toBe('image/png');
  });

  it('throws not found when stash returns no matching media asset', async () => {
    const { dbService } = createDbMock([
      {
        type: 'STASH',
        enabled: true,
        status: 'CONFIGURED',
        baseUrl: 'http://stash.local',
        apiKey: 'secret',
      },
    ]);
    openSceneScreenshotMock.mockResolvedValue(null);

    const service = new MediaService(dbService, stashAdapter);
    await expect(service.getStashSceneScreenshot('411')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws service unavailable when stash is not configured', async () => {
    const { dbService } = createDbMock([]);

    const service = new MediaService(dbService, stashAdapter);
    await expect(service.getStashStudioLogo('studio-1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(openStudioLogoMock).not.toHaveBeenCalled();
  });
});
