import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { StashAdapter, type StashProtectedAssetResponse } from '../providers/stash/stash.adapter';
import { DbService } from '../db/db.service';
import { integrationConfig } from '../db/schema';

@Injectable()
export class MediaService {
  constructor(
    private readonly dbService: DbService,
    private readonly stashAdapter: StashAdapter,
  ) {}

  private get db() { return this.dbService.db; }

  async getStashSceneScreenshot(sceneId: string): Promise<StashProtectedAssetResponse> {
    const config = await this.getStashConfig();
    const asset = await this.stashAdapter.openSceneScreenshot(sceneId, config);
    if (!asset) {
      throw new NotFoundException('Stash media asset not found.');
    }

    return asset;
  }

  async getStashStudioLogo(studioId: string): Promise<StashProtectedAssetResponse> {
    const config = await this.getStashConfig();
    const asset = await this.stashAdapter.openStudioLogo(studioId, config);
    if (!asset) {
      throw new NotFoundException('Stash media asset not found.');
    }

    return asset;
  }

  private async getStashConfig(): Promise<{ baseUrl: string; apiKey?: string | null }> {
    const [integration] = await this.db
      .select()
      .from(integrationConfig)
      .where(eq(integrationConfig.type, 'STASH'))
      .limit(1);
    const baseUrl = integration?.baseUrl?.trim();

    if (!integration || !integration.enabled || integration.status !== 'CONFIGURED' || !baseUrl) {
      throw new ServiceUnavailableException('Stash media is unavailable.');
    }

    return {
      baseUrl,
      apiKey: integration.apiKey,
    };
  }
}
