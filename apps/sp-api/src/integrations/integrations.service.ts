import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { asc, eq, inArray } from 'drizzle-orm';
import {
  StashAdapter,
  StashAdapterBaseConfig,
} from '../providers/stash/stash.adapter';
import {
  StashdbAdapter,
  StashdbAdapterBaseConfig,
} from '../providers/stashdb/stashdb.adapter';
import {
  WhisparrAdapter,
  WhisparrAdapterBaseConfig,
} from '../providers/whisparr/whisparr.adapter';
import {
  CATALOG_PROVIDER_KEYS,
  type CatalogProviderIntegrationType,
  buildCatalogProviderSelectionConfig,
  configuredCatalogProviderTypeFromIntegrations,
  getCatalogProviderLabel,
  instanceCatalogProviderTypeFromIntegrations,
  isCatalogProviderIntegrationType,
} from '../providers/catalog/catalog-provider.util';
import { DbService } from '../db/db.service';
import {
  type IntegrationConfig,
  type IntegrationStatus,
  IntegrationType,
  integrationConfig,
} from '../db/schema';
import { RuntimeHealthService } from '../runtime-health/runtime-health.service';
import { RuntimeHealthResponse } from '../runtime-health/runtime-health.types';
import { runtimeHealthServiceForIntegration } from './integration-runtime-health.util';
import { UpdateIntegrationDto } from './dto/update-integration.dto';

type PersistedIntegrationValues = {
  enabled: boolean;
  name: string | null;
  baseUrl: string | null;
  apiKey: string | null;
};

type PersistedIntegrationState = {
  status: IntegrationStatus;
  lastHealthyAt: Date | null;
  lastErrorAt: Date | null;
  lastErrorMessage: string | null;
};

type TestedIntegrationConfig = IntegrationConfig & {
  status: Extract<IntegrationStatus, 'CONFIGURED' | 'ERROR'>;
};

@Injectable()
export class IntegrationsService {
  constructor(
    private readonly dbService: DbService,
    private readonly stashAdapter: StashAdapter,
    private readonly stashdbAdapter: StashdbAdapter,
    private readonly whisparrAdapter: WhisparrAdapter,
    private readonly runtimeHealthService: RuntimeHealthService,
  ) {}

  private get db() { return this.dbService.db; }

  findAll(): Promise<IntegrationConfig[]> {
    return this.db.select().from(integrationConfig).orderBy(asc(integrationConfig.type));
  }

  async upsert(
    type: IntegrationType,
    dto: UpdateIntegrationDto,
  ): Promise<IntegrationConfig> {
    const existing = await this.findOneOrNull(type);
    const isCatalogProvider = isCatalogProviderIntegrationType(type);
    const persistedValues = this.resolvePersistedValues(type, dto, existing);
    const configured = this.hasSavedConfig(type, persistedValues);
    const runtimeHealthInvalidated = this.runtimeHealthInvalidatedBySave(
      existing,
      persistedValues,
      configured,
    );

    if (isCatalogProvider) {
      await this.assertCatalogProviderSaveAllowed(type, configured);
    }

    const healthState = this.resolveSavedHealthState(
      existing,
      persistedValues,
      configured,
    );
    const selectionConfig =
      isCatalogProvider && configured
        ? this.catalogProviderSelectionConfig()
        : null;
    const upsertValues = {
      type,
      ...persistedValues,
      ...healthState,
      ...(selectionConfig ? { config: selectionConfig } : {}),
    };
    const upsertSet = {
      ...persistedValues,
      ...healthState,
      ...(selectionConfig ? { config: selectionConfig } : {}),
      updatedAt: new Date(),
    };

    let integration: IntegrationConfig;

    if (isCatalogProvider && configured) {
      integration = await this.db.transaction(async (tx) => {
        await tx
          .update(integrationConfig)
          .set({ ...this.resetPayload(), updatedAt: new Date() })
          .where(inArray(integrationConfig.type, this.otherCatalogProviderTypes(type)));
        const [row] = await tx
          .insert(integrationConfig)
          .values({ id: crypto.randomUUID(), ...upsertValues, status: upsertValues.status ?? 'NOT_CONFIGURED', lastHealthyAt: null, lastErrorAt: null, lastErrorMessage: null, createdAt: new Date(), updatedAt: new Date() })
          .onConflictDoUpdate({ target: integrationConfig.type, set: upsertSet })
          .returning();
        return row;
      });
    } else {
      const [row] = await this.db
        .insert(integrationConfig)
        .values({ id: crypto.randomUUID(), ...upsertValues, status: upsertValues.status ?? 'NOT_CONFIGURED', lastHealthyAt: null, lastErrorAt: null, lastErrorMessage: null, createdAt: new Date(), updatedAt: new Date() })
        .onConflictDoUpdate({ target: integrationConfig.type, set: upsertSet })
        .returning();
      integration = row;
    }

    if (runtimeHealthInvalidated) {
      await this.clearRuntimeHealth(type);
    }

    return integration;
  }

  async findOne(type: IntegrationType): Promise<IntegrationConfig> {
    const integration = await this.findOneOrNull(type);

    if (!integration) {
      throw new NotFoundException(`Integration ${type} not found`);
    }

    return integration;
  }

  async testIntegration(
    type: IntegrationType,
    dto: UpdateIntegrationDto,
  ): Promise<TestedIntegrationConfig> {
    if (isCatalogProviderIntegrationType(type)) {
      await this.assertCatalogProviderMutationAllowed(type);
    }

    const existing = await this.findOneOrNull(type);
    const persistedValues = this.resolvePersistedValues(type, dto, existing);
    const selectionConfig = isCatalogProviderIntegrationType(type)
      ? this.catalogProviderSelectionConfig()
      : null;
    const configChanged = this.connectionDetailsChanged(existing, persistedValues);
    const runtimeService = runtimeHealthServiceForIntegration(type);

    try {
      const config = this.resolveTestConfig(persistedValues);

      switch (type) {
        case IntegrationType.STASH:
          await this.stashAdapter.testConnection(config);
          break;
        case IntegrationType.STASHDB:
        case IntegrationType.FANSDB:
          await this.stashdbAdapter.testConnection(config);
          break;
        case IntegrationType.WHISPARR:
          await this.whisparrAdapter.testConnection(config);
          break;
      }

      const now = new Date();
      const integration = (await this.persistIntegration(
        type,
        {
          ...persistedValues,
          status: 'CONFIGURED',
          lastHealthyAt: now,
          lastErrorAt: null,
          lastErrorMessage: null,
        },
        selectionConfig,
      )) as TestedIntegrationConfig;
      await this.runtimeHealthService.recordManualRecovery(runtimeService);
      return integration;
    } catch (error) {
      const message = this.resolveErrorMessage(error);
      const integration = (await this.persistIntegration(
        type,
        {
          ...persistedValues,
          status: 'ERROR',
          lastHealthyAt:
            configChanged || !existing?.lastHealthyAt
              ? null
              : existing.lastHealthyAt,
          lastErrorAt: new Date(),
          lastErrorMessage: message,
        },
        selectionConfig,
      )) as TestedIntegrationConfig;

      if (configChanged) {
        await this.runtimeHealthService.clearService(runtimeService);
      }

      return integration;
    }
  }

  async reset(type: IntegrationType): Promise<IntegrationConfig> {
    if (isCatalogProviderIntegrationType(type)) {
      const resetRecords = await this.db.transaction(async (tx) => {
        const results: IntegrationConfig[] = [];
        for (const providerType of CATALOG_PROVIDER_KEYS) {
          const payload = this.resetPayload();
          const [row] = await tx
            .insert(integrationConfig)
            .values({ id: crypto.randomUUID(), type: providerType, ...payload, createdAt: new Date(), updatedAt: new Date() })
            .onConflictDoUpdate({ target: integrationConfig.type, set: { ...payload, updatedAt: new Date() } })
            .returning();
          results.push(row);
        }
        return results;
      });

      const resetIntegration = resetRecords.find(
        (integration) => integration.type === type,
      );
      if (resetIntegration) {
        await this.clearRuntimeHealth(type);
        return resetIntegration;
      }
    }

    const payload = this.resetPayload();
    const [integration] = await this.db
      .insert(integrationConfig)
      .values({ id: crypto.randomUUID(), type, ...payload, createdAt: new Date(), updatedAt: new Date() })
      .onConflictDoUpdate({ target: integrationConfig.type, set: { ...payload, updatedAt: new Date() } })
      .returning();

    await this.clearRuntimeHealth(type);

    return integration;
  }

  async resetAll(): Promise<IntegrationConfig[]> {
    const types = Object.values(IntegrationType) as IntegrationType[];

    const resetRecords = await this.db.transaction(async (tx) => {
      const results: IntegrationConfig[] = [];
      for (const type of types) {
        const payload = this.resetPayload();
        const [row] = await tx
          .insert(integrationConfig)
          .values({ id: crypto.randomUUID(), type, ...payload, createdAt: new Date(), updatedAt: new Date() })
          .onConflictDoUpdate({ target: integrationConfig.type, set: { ...payload, updatedAt: new Date() } })
          .returning();
        results.push(row);
      }
      return results;
    });

    await this.runtimeHealthService.clearAllServices();

    return resetRecords.sort((a, b) => a.type.localeCompare(b.type));
  }

  async refreshRuntimeHealth(): Promise<RuntimeHealthResponse> {
    const integrations = await this.findAll();
    const activeCatalogProviderType =
      configuredCatalogProviderTypeFromIntegrations(integrations);
    const probes = integrations
      .filter((integration) =>
        this.shouldProbeRuntimeHealth(integration, activeCatalogProviderType),
      )
      .map((integration) =>
        this.probeRuntimeHealthForIntegration(
          integration.type,
          this.resolveTestConfig(integration),
        ),
      );

    await Promise.allSettled(probes);

    return this.runtimeHealthService.getSummary();
  }

  private resetPayload() {
    return {
      enabled: true,
      name: null as string | null,
      baseUrl: null as string | null,
      apiKey: null as string | null,
      config: null as unknown,
      status: 'NOT_CONFIGURED' as const,
      lastHealthyAt: null as Date | null,
      lastErrorAt: null as Date | null,
      lastErrorMessage: null as string | null,
    };
  }

  private async assertCatalogProviderSaveAllowed(
    type: CatalogProviderIntegrationType,
    nextConfigured: boolean,
  ): Promise<void> {
    const configuredType =
      await this.assertCatalogProviderMutationAllowed(type);

    if (!configuredType) {
      return;
    }

    if (configuredType !== type) {
      throw new ConflictException(
        `This Stasharr instance is configured for ${getCatalogProviderLabel(configuredType)}. Reset catalog setup before configuring ${getCatalogProviderLabel(type)}.`,
      );
    }

    if (!nextConfigured) {
      throw new ConflictException(
        `This Stasharr instance is configured for ${getCatalogProviderLabel(type)}. Reset catalog setup before clearing or changing the catalog provider.`,
      );
    }
  }

  private async assertCatalogProviderMutationAllowed(
    type: CatalogProviderIntegrationType,
  ): Promise<CatalogProviderIntegrationType | null> {
    const configuredType = await this.getInstanceCatalogProviderType();

    if (!configuredType) {
      return null;
    }

    if (configuredType !== type) {
      throw new ConflictException(
        `This Stasharr instance is configured for ${getCatalogProviderLabel(configuredType)}. Reset catalog setup before configuring ${getCatalogProviderLabel(type)}.`,
      );
    }

    return configuredType;
  }

  private otherCatalogProviderTypes(
    type: CatalogProviderIntegrationType,
  ): CatalogProviderIntegrationType[] {
    return CATALOG_PROVIDER_KEYS.filter(
      (providerType) => providerType !== type,
    );
  }

  private resolveTestConfig(
    values: PersistedIntegrationValues,
  ):
    | StashAdapterBaseConfig
    | StashdbAdapterBaseConfig
    | WhisparrAdapterBaseConfig {
    const baseUrl = values.baseUrl;
    const apiKey = values.apiKey;

    if (!baseUrl) {
      throw new Error('Base URL is required to test this integration.');
    }

    return {
      baseUrl,
      apiKey,
    };
  }

  private resolvePersistedValues(
    type: IntegrationType,
    dto: UpdateIntegrationDto,
    existing: IntegrationConfig | null,
  ): PersistedIntegrationValues {
    return {
      enabled: isCatalogProviderIntegrationType(type)
        ? true
        : (dto.enabled ?? existing?.enabled ?? true),
      name: this.mergeNormalizedInput(existing?.name, dto.name),
      baseUrl: this.mergeNormalizedInput(existing?.baseUrl, dto.baseUrl),
      apiKey: this.mergeNormalizedInput(existing?.apiKey, dto.apiKey),
    };
  }

  private resolveSavedHealthState(
    existing: IntegrationConfig | null,
    values: PersistedIntegrationValues,
    configured: boolean,
  ): PersistedIntegrationState {
    if (!configured || !existing || this.connectionDetailsChanged(existing, values)) {
      return {
        status: 'NOT_CONFIGURED',
        lastHealthyAt: null,
        lastErrorAt: null,
        lastErrorMessage: null,
      };
    }

    return {
      status: existing.status,
      lastHealthyAt: existing.lastHealthyAt,
      lastErrorAt: existing.lastErrorAt,
      lastErrorMessage: existing.lastErrorMessage,
    };
  }

  private async persistIntegration(
    type: IntegrationType,
    state: PersistedIntegrationValues & PersistedIntegrationState,
    selectionConfig: unknown,
  ): Promise<IntegrationConfig> {
    const upsertValues = {
      type,
      ...state,
      ...(selectionConfig ? { config: selectionConfig } : {}),
    };
    const upsertSet = {
      ...state,
      ...(selectionConfig ? { config: selectionConfig } : {}),
      updatedAt: new Date(),
    };

    if (isCatalogProviderIntegrationType(type) && this.hasSavedConfig(type, state)) {
      return this.db.transaction(async (tx) => {
        await tx
          .update(integrationConfig)
          .set({ ...this.resetPayload(), updatedAt: new Date() })
          .where(inArray(integrationConfig.type, this.otherCatalogProviderTypes(type)));
        const [row] = await tx
          .insert(integrationConfig)
          .values({ id: crypto.randomUUID(), ...upsertValues, createdAt: new Date(), updatedAt: new Date() })
          .onConflictDoUpdate({ target: integrationConfig.type, set: upsertSet })
          .returning();
        return row;
      });
    }

    const [row] = await this.db
      .insert(integrationConfig)
      .values({ id: crypto.randomUUID(), ...upsertValues, createdAt: new Date(), updatedAt: new Date() })
      .onConflictDoUpdate({ target: integrationConfig.type, set: upsertSet })
      .returning();
    return row;
  }

  private hasSavedConfig(
    type: IntegrationType,
    values: Pick<PersistedIntegrationValues, 'name' | 'baseUrl' | 'apiKey'>,
  ): boolean {
    if (isCatalogProviderIntegrationType(type)) {
      return !!values.baseUrl;
    }

    return !!values.baseUrl || !!values.apiKey || !!values.name;
  }

  private connectionDetailsChanged(
    existing: IntegrationConfig | null,
    values: Pick<PersistedIntegrationValues, 'baseUrl' | 'apiKey'>,
  ): boolean {
    return (
      (existing?.baseUrl ?? null) !== values.baseUrl ||
      (existing?.apiKey ?? null) !== values.apiKey
    );
  }

  private runtimeHealthInvalidatedBySave(
    existing: IntegrationConfig | null,
    values: Pick<PersistedIntegrationValues, 'baseUrl' | 'apiKey'>,
    configured: boolean,
  ): boolean {
    return !configured || this.connectionDetailsChanged(existing, values);
  }

  private async clearRuntimeHealth(type: IntegrationType): Promise<void> {
    await this.runtimeHealthService.clearService(
      runtimeHealthServiceForIntegration(type),
    );
  }

  private shouldProbeRuntimeHealth(
    integration: IntegrationConfig,
    activeCatalogProviderType: CatalogProviderIntegrationType | null,
  ): boolean {
    if (
      !integration.enabled ||
      integration.status !== 'CONFIGURED' ||
      !integration.baseUrl?.trim()
    ) {
      return false;
    }

    if (
      isCatalogProviderIntegrationType(integration.type) &&
      integration.type !== activeCatalogProviderType
    ) {
      return false;
    }

    return true;
  }

  private async probeRuntimeHealthForIntegration(
    type: IntegrationType,
    config:
      | StashAdapterBaseConfig
      | StashdbAdapterBaseConfig
      | WhisparrAdapterBaseConfig,
  ): Promise<void> {
    switch (type) {
      case IntegrationType.STASH:
        await this.stashAdapter.probeConnection(config as StashAdapterBaseConfig);
        return;
      case IntegrationType.STASHDB:
      case IntegrationType.FANSDB:
        await this.stashdbAdapter.probeConnection(
          config as StashdbAdapterBaseConfig,
        );
        return;
      case IntegrationType.WHISPARR:
        await this.whisparrAdapter.probeConnection(
          config as WhisparrAdapterBaseConfig,
        );
        return;
    }
  }

  private mergeNormalizedInput(
    existingValue: string | null | undefined,
    nextValue: string | null | undefined,
  ): string | null {
    return this.normalizeInput(nextValue) ?? existingValue ?? null;
  }

  private async findOneOrNull(type: IntegrationType): Promise<IntegrationConfig | null> {
    const [row] = await this.db
      .select()
      .from(integrationConfig)
      .where(eq(integrationConfig.type, type))
      .limit(1);
    return row ?? null;
  }

  private async getInstanceCatalogProviderType(): Promise<CatalogProviderIntegrationType | null> {
    const catalogIntegrations = await this.db
      .select()
      .from(integrationConfig)
      .where(inArray(integrationConfig.type, [...CATALOG_PROVIDER_KEYS]))
      .orderBy(asc(integrationConfig.type));

    return instanceCatalogProviderTypeFromIntegrations(catalogIntegrations);
  }

  private catalogProviderSelectionConfig(): unknown {
    return buildCatalogProviderSelectionConfig();
  }

  private normalizeInput(value: string | null | undefined): string | null {
    if (typeof value !== 'string') {
      return null;
    }

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private resolveErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message.trim().length > 0) {
      return error.message;
    }

    return 'Integration test failed.';
  }
}
