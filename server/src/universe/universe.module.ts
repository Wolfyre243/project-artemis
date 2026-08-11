import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { UniverseService } from './universe.service';

/**
 * Owns "which symbols does Artemis track". Imported by ingestion, news and
 * discovery, all of which used to read the static `WATCHLIST` array directly.
 */
@Module({
  imports: [AppConfigModule, DatabaseModule],
  providers: [UniverseService],
  exports: [UniverseService],
})
export class UniverseModule {}
