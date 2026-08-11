import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/**
 * Thresholds for the market-wide hunt: which candidates are worth ingesting,
 * how loudly they may speak, and when they are given up on.
 *
 * Every value here is a judgement call rather than a fitted parameter, and all
 * of them are tunable without a redeploy — the same posture the rule
 * thresholds take by living in the database.
 */
@Injectable()
export class DiscoveryConfigProvider {
  public readonly enabled: boolean;
  public readonly scanIntervalSeconds: number;

  /** Liquidity floors — below these, a "move" is usually just a wide spread. */
  public readonly minPrice: number;
  public readonly minAvgVolume: number;
  public readonly minMarketCap: number;

  /** Multiple of the sector's median absolute move a candidate must clear. */
  public readonly sectorRelativeMultiplier: number;
  /** Used instead when the sector sample is too small to have an opinion. */
  public readonly absoluteMoveThreshold: number;
  public readonly sectorMinSampleSize: number;
  /** Uncached profile lookups a single scan may spend from the daily budget. */
  public readonly maxProfileLookupsPerScan: number;

  /** Score a discovered ticker needs before its signals become alerts. */
  public readonly alertScoreThreshold: number;
  /** Score at which a candidate earns a live stream slot. */
  public readonly promotionScore: number;
  /** Silence for this long sends a candidate dormant. */
  public readonly candidateTtlHours: number;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.enabled = this.config.get('DISCOVERY_ENABLED', { infer: true });
    this.scanIntervalSeconds = this.config.get(
      'DISCOVERY_SCAN_INTERVAL_SECONDS',
      { infer: true },
    );

    this.minPrice = this.config.get('DISCOVERY_MIN_PRICE', { infer: true });
    this.minAvgVolume = this.config.get('DISCOVERY_MIN_AVG_VOLUME', {
      infer: true,
    });
    this.minMarketCap = this.config.get('DISCOVERY_MIN_MARKET_CAP', {
      infer: true,
    });

    this.sectorRelativeMultiplier = this.config.get(
      'DISCOVERY_SECTOR_RELATIVE_MULTIPLIER',
      { infer: true },
    );
    this.absoluteMoveThreshold = this.config.get(
      'DISCOVERY_ABSOLUTE_MOVE_THRESHOLD',
      { infer: true },
    );
    this.sectorMinSampleSize = this.config.get('SECTOR_MIN_SAMPLE_SIZE', {
      infer: true,
    });
    this.maxProfileLookupsPerScan = this.config.get(
      'DISCOVERY_MAX_PROFILE_LOOKUPS_PER_SCAN',
      { infer: true },
    );

    this.alertScoreThreshold = this.config.get(
      'DISCOVERY_ALERT_SCORE_THRESHOLD',
      { infer: true },
    );
    this.promotionScore = this.config.get('DISCOVERY_PROMOTION_SCORE', {
      infer: true,
    });
    this.candidateTtlHours = this.config.get('DISCOVERY_CANDIDATE_TTL_HOURS', {
      infer: true,
    });
  }
}
