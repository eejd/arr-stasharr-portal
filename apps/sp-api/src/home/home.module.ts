import { Module } from '@nestjs/common';
import { HybridScenesModule } from '../hybrid-scenes/hybrid-scenes.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { LibraryModule } from '../library/library.module';
import { SceneStatusModule } from '../scene-status/scene-status.module';
import { HomeController } from './home.controller';
import { HomeService } from './home.service';

@Module({
  imports: [
    LibraryModule,
    IntegrationsModule,
    SceneStatusModule,
    HybridScenesModule,
  ],
  controllers: [HomeController],
  providers: [HomeService],
})
export class HomeModule {}
