import { Module } from '@nestjs/common';
import { StashModule } from '../providers/stash/stash.module';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  imports: [StashModule],
  controllers: [MediaController],
  providers: [MediaService],
})
export class MediaModule {}
