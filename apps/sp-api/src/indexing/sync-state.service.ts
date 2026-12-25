import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, isNull, lte, or } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { SyncJobStatus, syncState } from '../db/schema';

export type SyncState = typeof syncState.$inferSelect;

export interface SyncStateSuccessInput {
  cursor?: string | null;
  processedCount?: number | null;
  updatedCount?: number | null;
  durationMs?: number | null;
  runReason?: string | null;
}

@Injectable()
export class SyncStateService {
  private readonly logger = new Logger(SyncStateService.name);

  constructor(private readonly dbService: DbService) {}

  private get db() { return this.dbService.db; }

  async runWithLease<T>(
    config: {
      jobName: string;
      leaseMs: number;
      onSuccess?: (
        result: T,
        context: {
          durationMs: number;
        },
      ) => SyncStateSuccessInput;
    },
    handler: () => Promise<T>,
  ): Promise<T | null> {
    const lease = await this.tryAcquireLease(config.jobName, config.leaseMs);
    if (!lease) {
      this.logger.debug(`Skipping overlapping sync job: ${config.jobName}`);
      return null;
    }

    const startedAt = Date.now();

    try {
      const result = await handler();
      const durationMs = Date.now() - startedAt;
      await this.markSuccess(config.jobName, {
        durationMs,
        ...(config.onSuccess?.(result, { durationMs }) ?? {}),
      });
      return result;
    } catch (error) {
      await this.markFailure(config.jobName, error);
      throw error;
    }
  }

  async listStates(): Promise<SyncState[]> {
    return this.db.select().from(syncState).orderBy(asc(syncState.jobName));
  }

  async tryAcquireLease(
    jobName: string,
    leaseMs: number,
  ): Promise<SyncState | null> {
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + leaseMs);

    await this.db
      .insert(syncState)
      .values({ jobName, updatedAt: now })
      .onConflictDoNothing();

    const updated = await this.db
      .update(syncState)
      .set({
        status: SyncJobStatus.RUNNING,
        startedAt: now,
        finishedAt: null,
        leaseUntil,
        lastError: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(syncState.jobName, jobName),
          or(isNull(syncState.leaseUntil), lte(syncState.leaseUntil, now)),
        ),
      )
      .returning();

    if (updated.length === 0) {
      return null;
    }

    return updated[0];
  }

  async markSuccess(
    jobName: string,
    input?: SyncStateSuccessInput,
  ): Promise<void> {
    await this.recordSuccess(jobName, input);
  }

  async recordSuccess(
    jobName: string,
    input?: SyncStateSuccessInput,
  ): Promise<void> {
    const now = new Date();

    const updateSet: Partial<typeof syncState.$inferInsert> = {
      status: SyncJobStatus.SUCCEEDED,
      finishedAt: now,
      leaseUntil: null,
      lastSuccessAt: now,
      lastError: null,
      updatedAt: now,
    };

    if (input?.cursor !== undefined) updateSet.cursor = input.cursor;
    if (input?.processedCount !== undefined) updateSet.lastProcessedCount = input.processedCount;
    if (input?.updatedCount !== undefined) updateSet.lastUpdatedCount = input.updatedCount;
    if (input?.durationMs !== undefined) updateSet.lastDurationMs = input.durationMs;
    if (input?.runReason !== undefined) updateSet.lastRunReason = input.runReason;

    await this.db
      .insert(syncState)
      .values({
        jobName,
        status: SyncJobStatus.SUCCEEDED,
        startedAt: null,
        finishedAt: now,
        leaseUntil: null,
        lastError: null,
        lastSuccessAt: now,
        lastProcessedCount: input?.processedCount ?? null,
        lastUpdatedCount: input?.updatedCount ?? null,
        lastDurationMs: input?.durationMs ?? null,
        lastRunReason: input?.runReason ?? null,
        cursor: input?.cursor ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: syncState.jobName,
        set: updateSet,
      });
  }

  async markFailure(jobName: string, error: unknown): Promise<void> {
    const now = new Date();
    await this.db
      .update(syncState)
      .set({
        status: SyncJobStatus.FAILED,
        finishedAt: now,
        leaseUntil: null,
        lastError: this.serializeError(error),
        updatedAt: now,
      })
      .where(eq(syncState.jobName, jobName));
  }

  private serializeError(error: unknown): string {
    if (error instanceof Error) {
      const message = error.stack ?? error.message;
      return message.length > 4000
        ? `${message.slice(0, 4000)}...(truncated)`
        : message;
    }

    try {
      const serialized = JSON.stringify(error);
      if (!serialized) {
        return 'Unknown error';
      }

      return serialized.length > 4000
        ? `${serialized.slice(0, 4000)}...(truncated)`
        : serialized;
    } catch {
      return 'Unknown error';
    }
  }
}
