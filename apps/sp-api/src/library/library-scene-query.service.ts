import { Injectable } from '@nestjs/common';
import {
  and,
  arrayContains,
  arrayOverlaps,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  max,
  or,
  SQL,
} from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { librarySceneIndex } from '../db/schema';
import {
  LibrarySceneFeedItemDto,
  LibraryScenesFeedDto,
} from './dto/library-scenes-feed.dto';
import {
  LibrarySceneSort,
  LibrarySortDirection,
  LibraryTagMatchMode,
} from './dto/library-scenes-query.dto';

interface LibrarySceneQueryFilters {
  sort?: LibrarySceneSort;
  direction?: LibrarySortDirection;
  query?: string;
  tagIds?: string[];
  tagMode?: LibraryTagMatchMode;
  studioIds?: string[];
  favoritePerformersOnly?: boolean;
  favoriteStudiosOnly?: boolean;
  favoriteTagsOnly?: boolean;
}

type LibrarySceneListRow = {
  stashSceneId: string;
  linkedStashId: string | null;
  title: string;
  description: string | null;
  imageUrl: string | null;
  studioId: string | null;
  studioName: string | null;
  studioImageUrl: string | null;
  performerNames: string[];
  releaseDate: string | null;
  duration: number | null;
  viewUrl: string;
  localCreatedAt: Date | null;
};

@Injectable()
export class LibrarySceneQueryService {
  static readonly DEFAULT_PAGE = 1;
  static readonly DEFAULT_PER_PAGE = 24;
  static readonly DEFAULT_SORT: LibrarySceneSort = 'RELEASE_DATE';
  static readonly DEFAULT_DIRECTION: LibrarySortDirection = 'DESC';
  static readonly DEFAULT_TAG_MODE: LibraryTagMatchMode = 'OR';

  constructor(private readonly dbService: DbService) {}

  private get db() { return this.dbService.db; }

  async getScenesFeed(
    page = LibrarySceneQueryService.DEFAULT_PAGE,
    perPage = LibrarySceneQueryService.DEFAULT_PER_PAGE,
    filters: LibrarySceneQueryFilters = {},
  ): Promise<LibraryScenesFeedDto> {
    const normalizedFilters = this.normalizeFilters(filters);
    const where = this.buildWhere(normalizedFilters);
    const orderBy = this.buildOrderBy(
      normalizedFilters.sort,
      normalizedFilters.direction,
    );

    const [rows, [{ total }], [{ latestSyncAt }]] = await Promise.all([
      this.db
        .select({
          stashSceneId: librarySceneIndex.stashSceneId,
          linkedStashId: librarySceneIndex.linkedStashId,
          title: librarySceneIndex.title,
          description: librarySceneIndex.description,
          imageUrl: librarySceneIndex.imageUrl,
          studioId: librarySceneIndex.studioId,
          studioName: librarySceneIndex.studioName,
          studioImageUrl: librarySceneIndex.studioImageUrl,
          performerNames: librarySceneIndex.performerNames,
          releaseDate: librarySceneIndex.releaseDate,
          duration: librarySceneIndex.duration,
          viewUrl: librarySceneIndex.viewUrl,
          localCreatedAt: librarySceneIndex.localCreatedAt,
        })
        .from(librarySceneIndex)
        .where(where)
        .orderBy(...orderBy)
        .offset((page - 1) * perPage)
        .limit(perPage),
      this.db
        .select({ total: count() })
        .from(librarySceneIndex)
        .where(where),
      this.db
        .select({ latestSyncAt: max(librarySceneIndex.lastSyncedAt) })
        .from(librarySceneIndex)
        .where(where),
    ]);

    const totalCount = Number(total);

    return {
      total: totalCount,
      page,
      perPage,
      hasMore: page * perPage < totalCount,
      latestSyncAt,
      items: rows.map((row) => this.toSceneFeedItem(row)),
    };
  }

  async getScenesPreview(
    limit: number,
    filters: LibrarySceneQueryFilters = {},
  ): Promise<LibrarySceneFeedItemDto[]> {
    const normalizedFilters = this.normalizeFilters(filters);
    const where = this.buildWhere(normalizedFilters);
    const orderBy = this.buildOrderBy(
      normalizedFilters.sort,
      normalizedFilters.direction,
    );

    const rows = await this.db
      .select({
        stashSceneId: librarySceneIndex.stashSceneId,
        linkedStashId: librarySceneIndex.linkedStashId,
        title: librarySceneIndex.title,
        description: librarySceneIndex.description,
        imageUrl: librarySceneIndex.imageUrl,
        studioId: librarySceneIndex.studioId,
        studioName: librarySceneIndex.studioName,
        studioImageUrl: librarySceneIndex.studioImageUrl,
        performerNames: librarySceneIndex.performerNames,
        releaseDate: librarySceneIndex.releaseDate,
        duration: librarySceneIndex.duration,
        viewUrl: librarySceneIndex.viewUrl,
        localCreatedAt: librarySceneIndex.localCreatedAt,
      })
      .from(librarySceneIndex)
      .where(where)
      .orderBy(...orderBy)
      .limit(limit);

    return rows.map((row) => this.toSceneFeedItem(row));
  }

  private normalizeFilters(
    filters: LibrarySceneQueryFilters,
  ): Required<LibrarySceneQueryFilters> & { query: string } {
    return {
      sort: filters.sort ?? LibrarySceneQueryService.DEFAULT_SORT,
      direction:
        filters.direction ?? LibrarySceneQueryService.DEFAULT_DIRECTION,
      query: filters.query?.trim() ?? '',
      tagIds: this.normalizeIds(filters.tagIds ?? []),
      tagMode: filters.tagMode ?? LibrarySceneQueryService.DEFAULT_TAG_MODE,
      studioIds: this.normalizeIds(filters.studioIds ?? []),
      favoritePerformersOnly: filters.favoritePerformersOnly ?? false,
      favoriteStudiosOnly: filters.favoriteStudiosOnly ?? false,
      favoriteTagsOnly: filters.favoriteTagsOnly ?? false,
    };
  }

  private buildWhere(
    filters: Required<LibrarySceneQueryFilters> & { query: string },
  ): SQL | undefined {
    const conditions: SQL[] = [];

    if (filters.query) {
      conditions.push(
        or(
          ilike(librarySceneIndex.title, `%${filters.query}%`),
          ilike(librarySceneIndex.description, `%${filters.query}%`),
          ilike(librarySceneIndex.studioName, `%${filters.query}%`),
        )!,
      );
    }

    if (filters.tagIds.length > 0) {
      conditions.push(
        filters.tagMode === 'AND'
          ? arrayContains(librarySceneIndex.tagIds, filters.tagIds)
          : arrayOverlaps(librarySceneIndex.tagIds, filters.tagIds),
      );
    }

    if (filters.studioIds.length > 0) {
      conditions.push(inArray(librarySceneIndex.studioId, filters.studioIds));
    }

    if (filters.favoritePerformersOnly) {
      conditions.push(eq(librarySceneIndex.hasFavoritePerformer, true));
    }

    if (filters.favoriteStudiosOnly) {
      conditions.push(eq(librarySceneIndex.favoriteStudio, true));
    }

    if (filters.favoriteTagsOnly) {
      conditions.push(eq(librarySceneIndex.hasFavoriteTag, true));
    }

    return conditions.length > 0 ? and(...conditions) : undefined;
  }

  private buildOrderBy(
    sort: LibrarySceneSort,
    direction: LibrarySortDirection,
  ) {
    const order = direction === 'ASC' ? asc : desc;

    switch (sort) {
      case 'TITLE':
        return [order(librarySceneIndex.title), asc(librarySceneIndex.stashSceneId)];
      case 'RELEASE_DATE':
        return [
          order(librarySceneIndex.releaseDate),
          asc(librarySceneIndex.title),
          asc(librarySceneIndex.stashSceneId),
        ];
      case 'CREATED_AT':
        return [
          order(librarySceneIndex.localCreatedAt),
          asc(librarySceneIndex.title),
          asc(librarySceneIndex.stashSceneId),
        ];
      case 'UPDATED_AT':
      default:
        return [
          order(librarySceneIndex.localUpdatedAt),
          asc(librarySceneIndex.title),
          asc(librarySceneIndex.stashSceneId),
        ];
    }
  }

  private toSceneFeedItem(
    row: LibrarySceneListRow,
  ): LibrarySceneFeedItemDto {
    const screenshotUrl = row.imageUrl
      ? `/api/media/stash/scenes/${encodeURIComponent(row.stashSceneId)}/screenshot`
      : null;
    const studioLogoUrl =
      row.studioId && row.studioImageUrl
        ? `/api/media/stash/studios/${encodeURIComponent(row.studioId)}/logo`
        : null;

    return {
      id: row.stashSceneId,
      activeCatalogSceneId: row.linkedStashId,
      title: row.title,
      description: row.description,
      imageUrl: screenshotUrl,
      cardImageUrl: screenshotUrl,
      studioId: row.studioId,
      studio: row.studioName,
      studioImageUrl: studioLogoUrl,
      performerNames: row.performerNames,
      releaseDate: row.releaseDate,
      duration: row.duration,
      localCreatedAt: row.localCreatedAt,
      type: 'SCENE',
      source: 'STASH',
      viewUrl: row.viewUrl,
    };
  }

  private normalizeIds(values: string[]): string[] {
    return Array.from(
      new Set(
        values.map((value) => value.trim()).filter((value) => value.length > 0),
      ),
    );
  }
}
