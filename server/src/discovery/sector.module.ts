import { Module } from '@nestjs/common';
import { DatabaseModule } from '@/db/db.module';
import { SectorService } from './sector.service';

/**
 * Sector lookup, split out from `DiscoveryModule` so scoring can depend on it
 * without a cycle: discovery needs signals, and signals need sector context.
 * This module depends on nothing but the database.
 */
@Module({
  imports: [DatabaseModule],
  providers: [SectorService],
  exports: [SectorService],
})
export class SectorModule {}
