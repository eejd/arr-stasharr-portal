import { DbService } from '../db/db.service';
import { createMockDb, type Row } from '../__test-helpers__/drizzle-in-memory-db';
import { librarySceneIndex } from '../db/schema';
import { LibrarySceneQueryService } from './library-scene-query.service';
import { LibraryService } from './library.service';

function buildLibraryRow(overrides: Record<string, unknown> = {}): Row {
  return {
    stashSceneId: '411',
    linkedStashId: 'stash-411',
    linkedCatalogRefs: ['STASHDB|stash-411'],
    title: 'Fresh Local Scene',
    description: 'Already indexed locally.',
    imageUrl: 'http://stash.local/images/411.jpg',
    studioId: 'studio-1',
    studioName: 'Archive',
    studioImageUrl: 'http://stash.local/studios/archive.jpg',
    performerIds: ['performer-1'],
    performerNames: ['Performer One'],
    tagIds: ['tag-1', 'tag-2'],
    tagNames: ['Tag One', 'Tag Two'],
    releaseDate: '2026-03-24',
    duration: 1800,
    viewUrl: 'http://stash.local/scenes/411',
    localCreatedAt: new Date('2026-03-23T00:00:00.000Z'),
    localUpdatedAt: new Date('2026-03-24T00:00:00.000Z'),
    hasFavoritePerformer: false,
    favoriteStudio: false,
    hasFavoriteTag: false,
    lastSyncedAt: new Date('2026-03-30T00:00:00.000Z'),
    createdAt: new Date('2026-03-30T00:00:00.000Z'),
    updatedAt: new Date('2026-03-30T00:00:00.000Z'),
    ...overrides,
  };
}

function createDbMock(initialRows: Row[] = []) {
  const libraryStore = new Map<string, Row>(
    initialRows.map((r) => [String(r.stashSceneId), r]),
  );
  const tableMap = new Map([
    [librarySceneIndex, { store: libraryStore, primaryKey: (r: Row) => String(r.stashSceneId) }],
  ]);
  const db = createMockDb(tableMap);
  // searchTags / searchStudios use db.execute(sql`...`) which is already a jest.fn()
  return { dbService: { db } as unknown as DbService, libraryStore };
}

describe('LibraryService', () => {
  it('builds the library feed from the local-library projection', async () => {
    const { dbService } = createDbMock([buildLibraryRow()]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(1, 2);

    expect(result.total).toBe(1);
    expect(result.hasMore).toBe(false);
    expect(result.latestSyncAt).toEqual(new Date('2026-03-30T00:00:00.000Z'));
    expect(result.items).toEqual([
      {
        id: '411',
        activeCatalogSceneId: 'stash-411',
        title: 'Fresh Local Scene',
        description: 'Already indexed locally.',
        imageUrl: '/api/media/stash/scenes/411/screenshot',
        cardImageUrl: '/api/media/stash/scenes/411/screenshot',
        studioId: 'studio-1',
        studio: 'Archive',
        studioImageUrl: '/api/media/stash/studios/studio-1/logo',
        performerNames: ['Performer One'],
        releaseDate: '2026-03-24',
        duration: 1800,
        localCreatedAt: new Date('2026-03-23T00:00:00.000Z'),
        type: 'SCENE',
        source: 'STASH',
        viewUrl: 'http://stash.local/scenes/411',
      },
    ]);
  });

  it('loads a preview-sized projection slice without counting the full result set', async () => {
    const { dbService } = createDbMock([buildLibraryRow()]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesPreview(
      12,
      'CREATED_AT',
      'DESC',
      'archive',
      [' tag-1 ', 'tag-1'],
      'AND',
      [' studio-1 ', 'studio-1'],
      true,
      false,
      true,
    );

    // The row should NOT match since hasFavoritePerformer=false, hasFavoriteTag=false
    expect(result).toEqual([]);
  });

  it('does not expose a catalog link id when the projection lacks an active-provider match', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({
        linkedStashId: null,
        linkedCatalogRefs: ['FANSDB|stash-411'],
      }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(1, 1);

    expect(result.items).toEqual([
      expect.objectContaining({
        id: '411',
        activeCatalogSceneId: null,
      }),
    ]);
  });

  it('applies text query filter by title match', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'match', title: 'Archive Scene', studioName: 'Generic Studio', description: 'A scene.' }),
      buildLibraryRow({ stashSceneId: 'no-match', title: 'Unrelated Title', studioName: 'Generic Studio', description: 'A scene.' }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(1, 24, 'RELEASE_DATE', 'DESC', 'archive');

    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe('match');
  });

  it('applies AND tag filter requiring all tags to be present', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'both', tagIds: ['tag-1', 'tag-2'] }),
      buildLibraryRow({ stashSceneId: 'one-only', tagIds: ['tag-1'] }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(
      1, 24, 'RELEASE_DATE', 'DESC',
      undefined, ['tag-1', 'tag-2'], 'AND',
    );

    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe('both');
  });

  it('applies OR tag filter requiring any tag to be present', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'tag1', tagIds: ['tag-1'] }),
      buildLibraryRow({ stashSceneId: 'tag2', tagIds: ['tag-2'] }),
      buildLibraryRow({ stashSceneId: 'none', tagIds: [] }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(
      1, 24, 'RELEASE_DATE', 'DESC',
      undefined, ['tag-1', 'tag-2'], 'OR',
    );

    expect(result.total).toBe(2);
    expect(result.items.map((i) => i.id).sort()).toEqual(['tag1', 'tag2']);
  });

  it('applies studio filter', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'match', studioId: 'studio-1' }),
      buildLibraryRow({ stashSceneId: 'no-match', studioId: 'studio-2' }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(
      1, 24, 'RELEASE_DATE', 'DESC',
      undefined, [], 'OR', ['studio-1'],
    );

    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe('match');
  });

  it('applies local favorite performer filter', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'fav', hasFavoritePerformer: true }),
      buildLibraryRow({ stashSceneId: 'not-fav', hasFavoritePerformer: false }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(
      1, 24, 'RELEASE_DATE', 'DESC',
      undefined, [], 'OR', [],
      true, false, false,
    );

    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe('fav');
  });

  it('applies local favorite studio filter', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'fav', favoriteStudio: true }),
      buildLibraryRow({ stashSceneId: 'not-fav', favoriteStudio: false }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(
      1, 24, 'UPDATED_AT', 'DESC',
      undefined, [], 'OR', [],
      false, true, false,
    );

    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe('fav');
  });

  it('returns indexed tag options from the local-library projection', async () => {
    const { dbService } = createDbMock();
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    // db.execute is mocked by createMockDb to return { rows: [{result:1}] }
    // Patch it to return tag results
    (dbService.db as unknown as Record<string, unknown>).execute = jest.fn().mockResolvedValue({
      rows: [
        { id: 'tag-1', name: 'Tag One' },
        { id: 'tag-2', name: 'Tag Two' },
      ],
    });

    await expect(service.searchTags('tag')).resolves.toEqual([
      { id: 'tag-1', name: 'Tag One' },
      { id: 'tag-2', name: 'Tag Two' },
    ]);
  });

  it('returns indexed studio options from the local-library projection', async () => {
    const { dbService } = createDbMock();
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    (dbService.db as unknown as Record<string, unknown>).execute = jest.fn().mockResolvedValue({
      rows: [{ id: 'studio-1', name: 'Archive' }],
    });

    await expect(service.searchStudios('arch')).resolves.toEqual([
      { id: 'studio-1', name: 'Archive' },
    ]);
  });

  it('skips tag and studio search queries when the query is blank', async () => {
    const { dbService } = createDbMock();
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));
    const executeSpy = jest.spyOn(dbService.db, 'execute');

    await expect(service.searchTags('   ')).resolves.toEqual([]);
    await expect(service.searchStudios('')).resolves.toEqual([]);

    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('deduplicates trimmed tag and studio filters', async () => {
    const { dbService } = createDbMock([
      buildLibraryRow({ stashSceneId: 'match', tagIds: ['tag-1', 'tag-2'], studioId: 'studio-1' }),
      buildLibraryRow({ stashSceneId: 'no-tag', tagIds: [], studioId: 'studio-1' }),
      buildLibraryRow({ stashSceneId: 'no-studio', tagIds: ['tag-1'], studioId: 'studio-99' }),
    ]);
    const service = new LibraryService(dbService, new LibrarySceneQueryService(dbService));

    const result = await service.getScenesFeed(
      1, 24, 'RELEASE_DATE', 'DESC',
      undefined, [' tag-1 ', 'tag-1', 'tag-2'], 'OR', [' studio-1 ', 'studio-1', 'studio-2'],
    );

    // OR tags: matches tag-1 or tag-2; studio in [studio-1, studio-2]
    // 'match' has tag-1+tag-2 and studio-1 → matches
    // 'no-tag' has no tags → no tag match
    // 'no-studio' has tag-1 but studio-99 → no studio match
    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe('match');
  });
});
