import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { SectorSlug } from '@artemis/shared';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  sector as sectorTable,
  sectorSnapshot as sectorSnapshotTable,
} from '@/db/schema';
import type { SectorStats } from './sector-stats';

export const UNKNOWN_SECTOR: SectorSlug = 'unknown';

/**
 * Provider sector names, normalised, mapped onto our slugs.
 *
 * Providers disagree on wording — FMP says "Financial Services" where the GICS
 * name is "Financials", and several use "Basic Materials" for "Materials".
 * Rather than accept whatever string arrives and end up with a dozen
 * near-duplicate sectors that each get their own quota, everything is forced
 * through this table and anything unrecognised lands in `unknown`.
 */
const SECTOR_ALIASES: Record<string, SectorSlug> = {
  technology: 'technology',
  'information technology': 'technology',
  tech: 'technology',
  healthcare: 'healthcare',
  'health care': 'healthcare',
  financials: 'financials',
  'financial services': 'financials',
  financial: 'financials',
  'consumer discretionary': 'consumer-discretionary',
  'consumer cyclical': 'consumer-discretionary',
  'consumer staples': 'consumer-staples',
  'consumer defensive': 'consumer-staples',
  energy: 'energy',
  industrials: 'industrials',
  industrial: 'industrials',
  materials: 'materials',
  'basic materials': 'materials',
  'real estate': 'real-estate',
  utilities: 'utilities',
  'communication services': 'communication-services',
  communications: 'communication-services',
};

interface SectorRow {
  id: string;
  slug: string;
  candidateQuota: number;
}

/**
 * Sector lookup and the per-scan snapshots that sector-relative scoring reads.
 *
 * Rows are cached because they change only when the seed runs, and because
 * every admitted candidate needs a sector id.
 */
@Injectable()
export class SectorService implements OnModuleInit {
  private readonly logger = new Logger(SectorService.name);

  private bySlug = new Map<string, SectorRow>();
  private byId = new Map<string, SectorRow>();

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.refresh();
  }

  async refresh(): Promise<void> {
    const rows = await this.db
      .select({
        id: sectorTable.id,
        slug: sectorTable.slug,
        candidateQuota: sectorTable.candidateQuota,
      })
      .from(sectorTable)
      .where(eq(sectorTable.isActive, true));

    this.bySlug = new Map(rows.map((row) => [row.slug, row]));
    this.byId = new Map(rows.map((row) => [row.id, row]));

    if (rows.length === 0) {
      this.logger.warn(
        'No sectors in the database — run db:seed, or every candidate ' +
          'will be filed as unclassified',
      );
    }
  }

  /** Maps a provider's sector string to one of our slugs. */
  slugFor(providerSector: string | null | undefined): SectorSlug {
    if (!providerSector) return UNKNOWN_SECTOR;
    const normalized = providerSector.trim().toLowerCase();
    return SECTOR_ALIASES[normalized] ?? UNKNOWN_SECTOR;
  }

  idFor(slug: string): string | null {
    return this.bySlug.get(slug)?.id ?? null;
  }

  slugForId(id: string | null): string | null {
    return id ? (this.byId.get(id)?.slug ?? null) : null;
  }

  quotas(): { slug: string; candidateQuota: number }[] {
    return [...this.bySlug.values()].map((row) => ({
      slug: row.slug,
      candidateQuota: row.candidateQuota,
    }));
  }

  slugs(): string[] {
    return [...this.bySlug.keys()];
  }

  /** Persists one scan's aggregates so later scans have context to compare to. */
  async recordSnapshots(
    stats: ReadonlyMap<string, SectorStats>,
    capturedAt: Date = new Date(),
  ): Promise<void> {
    for (const [slug, entry] of stats) {
      const sectorId = this.idFor(slug);
      if (!sectorId) continue;

      await this.db.insert(sectorSnapshotTable).values({
        sectorId,
        capturedAt,
        medianAbsPercentChange: entry.medianAbsPercentChange,
        averagePercentChange: entry.averagePercentChange,
        medianRelativeVolume: entry.medianRelativeVolume,
        sampleSize: entry.sampleSize,
      });
    }
  }

  /**
   * The most recent snapshot per sector.
   *
   * Snapshots with no usable median are still returned: the filter needs to
   * tell "no data" (fall back to the absolute threshold) from "median is
   * small" (a low bar), and collapsing the two would silently admit far more
   * than intended.
   */
  async latestStats(): Promise<Map<string, SectorStats>> {
    const stats = new Map<string, SectorStats>();

    for (const [slug, row] of this.bySlug) {
      const [latest] = await this.db
        .select({
          medianAbsPercentChange: sectorSnapshotTable.medianAbsPercentChange,
          averagePercentChange: sectorSnapshotTable.averagePercentChange,
          medianRelativeVolume: sectorSnapshotTable.medianRelativeVolume,
          sampleSize: sectorSnapshotTable.sampleSize,
        })
        .from(sectorSnapshotTable)
        .where(eq(sectorSnapshotTable.sectorId, row.id))
        .orderBy(desc(sectorSnapshotTable.capturedAt))
        .limit(1);

      if (latest) stats.set(slug, latest);
    }

    return stats;
  }
}
