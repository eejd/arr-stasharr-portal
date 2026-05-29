import {
  Injectable,
  Logger,
} from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import {
  runtimeIntegrationHealth,
  RuntimeHealthServiceKey,
  RuntimeHealthStatus,
} from '../db/schema';
import {
  RuntimeHealthResponse,
  RuntimeHealthServiceSummary,
} from './runtime-health.types';

type RuntimeHealthRecord = typeof runtimeIntegrationHealth.$inferSelect;
type ServiceKey = typeof RuntimeHealthServiceKey[keyof typeof RuntimeHealthServiceKey];

interface RuntimeHealthSnapshot {
  exists: boolean;
  record: RuntimeHealthRecord;
}

@Injectable()
export class RuntimeHealthService {
  static readonly FAILURE_THRESHOLD = 2;
  private static readonly SERVICES: ServiceKey[] = [
    RuntimeHealthServiceKey.CATALOG,
    RuntimeHealthServiceKey.STASH,
    RuntimeHealthServiceKey.WHISPARR,
  ];
  private static readonly DEGRADED_FAILURE_THROTTLE_MS = 30_000;

  private readonly logger = new Logger(RuntimeHealthService.name);
  private readonly cache = new Map<ServiceKey, RuntimeHealthRecord>();
  private loadedAll = false;

  constructor(private readonly dbService: DbService) {}

  private get db() { return this.dbService.db; }

  async getSummary(): Promise<RuntimeHealthResponse> {
    await this.ensureAllLoaded();

    const services = {
      catalog: this.toSummary(RuntimeHealthServiceKey.CATALOG),
      stash: this.toSummary(RuntimeHealthServiceKey.STASH),
      whisparr: this.toSummary(RuntimeHealthServiceKey.WHISPARR),
    };

    return {
      degraded: Object.values(services).some((service) => service.degraded),
      failureThreshold: RuntimeHealthService.FAILURE_THRESHOLD,
      services,
    };
  }

  async recordFailure(service: ServiceKey, error: unknown): Promise<void> {
    const current = await this.getSnapshot(service);
    const now = new Date();
    const message = this.resolveErrorMessage(error);

    if (
      current.exists &&
      current.record.status === RuntimeHealthStatus.DEGRADED &&
      current.record.lastFailureAt &&
      current.record.lastErrorMessage === message &&
      now.getTime() - current.record.lastFailureAt.getTime() <
        RuntimeHealthService.DEGRADED_FAILURE_THROTTLE_MS
    ) {
      return;
    }

    const consecutiveFailures = current.record.consecutiveFailures + 1;
    const status =
      consecutiveFailures >= RuntimeHealthService.FAILURE_THRESHOLD
        ? RuntimeHealthStatus.DEGRADED
        : RuntimeHealthStatus.HEALTHY;

    const [persisted] = await this.db
      .insert(runtimeIntegrationHealth)
      .values({
        service,
        status,
        consecutiveFailures,
        lastFailureAt: now,
        lastErrorMessage: message,
        degradedAt: status === RuntimeHealthStatus.DEGRADED ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: runtimeIntegrationHealth.service,
        set: {
          status,
          consecutiveFailures,
          lastFailureAt: now,
          lastErrorMessage: message,
          degradedAt:
            status === RuntimeHealthStatus.DEGRADED
              ? (current.record.degradedAt ?? now)
              : null,
          updatedAt: now,
        },
      })
      .returning();

    this.cache.set(service, persisted);
  }

  async recordSuccess(service: ServiceKey): Promise<void> {
    const current = await this.getSnapshot(service);
    if (
      !current.exists ||
      (current.record.status === RuntimeHealthStatus.HEALTHY &&
        current.record.consecutiveFailures === 0)
    ) {
      return;
    }

    const now = new Date();
    const [persisted] = await this.db
      .update(runtimeIntegrationHealth)
      .set({ status: RuntimeHealthStatus.HEALTHY, consecutiveFailures: 0, lastHealthyAt: now, degradedAt: null, updatedAt: now })
      .where(eq(runtimeIntegrationHealth.service, service))
      .returning();

    this.cache.set(service, persisted);
  }

  async recordManualRecovery(service: ServiceKey): Promise<void> {
    const current = await this.getSnapshot(service);
    const now = new Date();
    const [persisted] = await this.db
      .insert(runtimeIntegrationHealth)
      .values({
        service,
        status: RuntimeHealthStatus.HEALTHY,
        consecutiveFailures: 0,
        lastHealthyAt: now,
        lastFailureAt: null,
        lastErrorMessage: null,
        degradedAt: null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: runtimeIntegrationHealth.service,
        set: {
          status: RuntimeHealthStatus.HEALTHY,
          consecutiveFailures: 0,
          lastHealthyAt: now,
          lastFailureAt: current.record.lastFailureAt,
          lastErrorMessage: current.record.lastErrorMessage,
          degradedAt: null,
          updatedAt: now,
        },
      })
      .returning();

    this.cache.set(service, persisted);
  }

  async clearService(service: ServiceKey): Promise<void> {
    await this.db.delete(runtimeIntegrationHealth).where(eq(runtimeIntegrationHealth.service, service));
    this.cache.delete(service);
  }

  async clearAllServices(): Promise<void> {
    await this.db
      .delete(runtimeIntegrationHealth)
      .where(inArray(runtimeIntegrationHealth.service, RuntimeHealthService.SERVICES));

    for (const service of RuntimeHealthService.SERVICES) {
      this.cache.delete(service);
    }
    this.loadedAll = false;
  }

  private async getSnapshot(service: ServiceKey): Promise<RuntimeHealthSnapshot> {
    await this.ensureLoaded(service);

    const cached = this.cache.get(service);
    if (cached) {
      return { exists: true, record: cached };
    }

    return { exists: false, record: this.buildDefaultRecord(service) };
  }

  private async ensureLoaded(service: ServiceKey): Promise<void> {
    if (this.cache.has(service) || this.loadedAll) {
      return;
    }

    const [record] = await this.db
      .select()
      .from(runtimeIntegrationHealth)
      .where(eq(runtimeIntegrationHealth.service, service))
      .limit(1);
    if (record) {
      this.cache.set(service, record);
    }
  }

  private async ensureAllLoaded(): Promise<void> {
    if (this.loadedAll) {
      return;
    }

    const records = await this.db.select().from(runtimeIntegrationHealth);
    for (const record of records) {
      this.cache.set(record.service, record);
    }

    this.loadedAll = true;
  }

  private toSummary(service: ServiceKey): RuntimeHealthServiceSummary {
    const record = this.cache.get(service) ?? this.buildDefaultRecord(service);

    return {
      service,
      status: record.status,
      degraded: record.status === RuntimeHealthStatus.DEGRADED,
      consecutiveFailures: record.consecutiveFailures,
      lastHealthyAt: record.lastHealthyAt?.toISOString() ?? null,
      lastFailureAt: record.lastFailureAt?.toISOString() ?? null,
      lastErrorMessage: record.lastErrorMessage,
      degradedAt: record.degradedAt?.toISOString() ?? null,
    };
  }

  private buildDefaultRecord(service: ServiceKey): RuntimeHealthRecord {
    const now = new Date(0);

    return {
      service,
      status: RuntimeHealthStatus.HEALTHY,
      consecutiveFailures: 0,
      lastHealthyAt: null,
      lastFailureAt: null,
      lastErrorMessage: null,
      degradedAt: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  private resolveErrorMessage(error: unknown): string {
    if (typeof error === 'string' && error.trim().length > 0) {
      return error.trim();
    }

    if (
      error &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string' &&
      error.message.trim().length > 0
    ) {
      return error.message.trim();
    }

    this.logger.warn('Runtime health recorded a failure without an error message.');
    return 'Runtime provider request failed.';
  }
}
