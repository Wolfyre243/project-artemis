import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/**
 * Configuration for the Phase 2 AI layer.
 *
 * `enabled` is a hard switch rather than a soft one: it is false unless both
 * `AI_ENABLED=true` and an API key is present, so a half-configured deployment
 * behaves like Phase 1 instead of failing one call at a time.
 */
@Injectable()
export class AiConfigProvider {
  public readonly apiKey: string | undefined;
  /** True only when the layer is switched on *and* usable. */
  public readonly enabled: boolean;

  public readonly chatModel: string;
  public readonly digestModel: string;
  public readonly embeddingModel: string;
  public readonly timeoutMs: number;
  public readonly dailyTokenBudget: number;

  public readonly articleBatchSize: number;
  public readonly maxArticlesPerPass: number;
  public readonly analyzeOutsideSession: boolean;

  public readonly admissionConfidence: number;
  public readonly maxAdmissionsPerScan: number;
  public readonly maxAdmissionsPerDay: number;

  public readonly rerateScoreDelta: number;
  public readonly maxReratesPerHour: number;

  public readonly themeMomentumZ: number;
  public readonly themeMinSymbols: number;

  public readonly ragTopK: number;

  public readonly convictionThreshold: number;
  public readonly minIndependentSources: number;
  public readonly minCitations: number;
  public readonly corroborationWindowHours: number;
  public readonly corroborationHalfLifeHours: number;
  public readonly verdictMaxArticles: number;
  public readonly calibrationMinSamples: number;
  public readonly calibrationLookbackDays: number;

  public readonly digestMaxArticles: number;
  public readonly digestMaxRanked: number;
  public readonly digestPredictions: boolean;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.apiKey = this.config.get('OPENAI_API_KEY', { infer: true });
    this.enabled =
      this.config.get('AI_ENABLED', { infer: true }) &&
      this.apiKey !== undefined;

    this.chatModel = this.config.get('AI_CHAT_MODEL', { infer: true });
    this.digestModel = this.config.get('AI_DIGEST_MODEL', { infer: true });
    this.embeddingModel = this.config.get('AI_EMBEDDING_MODEL', {
      infer: true,
    });
    this.timeoutMs = this.config.get('AI_TIMEOUT_MS', { infer: true });
    this.dailyTokenBudget = this.config.get('AI_DAILY_TOKEN_BUDGET', {
      infer: true,
    });

    this.articleBatchSize = this.config.get('AI_ARTICLE_BATCH_SIZE', {
      infer: true,
    });
    this.maxArticlesPerPass = this.config.get('AI_MAX_ARTICLES_PER_PASS', {
      infer: true,
    });
    this.analyzeOutsideSession = this.config.get('AI_ANALYZE_OUTSIDE_SESSION', {
      infer: true,
    });

    this.admissionConfidence = this.config.get('AI_ADMISSION_CONFIDENCE', {
      infer: true,
    });
    this.maxAdmissionsPerScan = this.config.get('AI_MAX_ADMISSIONS_PER_SCAN', {
      infer: true,
    });
    this.maxAdmissionsPerDay = this.config.get('AI_MAX_ADMISSIONS_PER_DAY', {
      infer: true,
    });

    this.rerateScoreDelta = this.config.get('AI_RERATE_SCORE_DELTA', {
      infer: true,
    });
    this.maxReratesPerHour = this.config.get('AI_MAX_RERATES_PER_HOUR', {
      infer: true,
    });

    this.themeMomentumZ = this.config.get('AI_THEME_MOMENTUM_Z', {
      infer: true,
    });
    this.themeMinSymbols = this.config.get('AI_THEME_MIN_SYMBOLS', {
      infer: true,
    });

    this.ragTopK = this.config.get('AI_RAG_TOP_K', { infer: true });

    this.convictionThreshold = this.config.get('AI_CONVICTION_THRESHOLD', {
      infer: true,
    });
    this.minIndependentSources = this.config.get('AI_MIN_INDEPENDENT_SOURCES', {
      infer: true,
    });
    this.minCitations = this.config.get('AI_MIN_CITATIONS', { infer: true });
    this.corroborationWindowHours = this.config.get(
      'AI_CORROBORATION_WINDOW_HOURS',
      { infer: true },
    );
    this.corroborationHalfLifeHours = this.config.get(
      'AI_CORROBORATION_HALF_LIFE_HOURS',
      { infer: true },
    );
    this.verdictMaxArticles = this.config.get('AI_VERDICT_MAX_ARTICLES', {
      infer: true,
    });
    this.calibrationMinSamples = this.config.get('AI_CALIBRATION_MIN_SAMPLES', {
      infer: true,
    });
    this.calibrationLookbackDays = this.config.get(
      'AI_CALIBRATION_LOOKBACK_DAYS',
      { infer: true },
    );

    this.digestMaxArticles = this.config.get('AI_DIGEST_MAX_ARTICLES', {
      infer: true,
    });
    this.digestMaxRanked = this.config.get('DIGEST_MAX_RANKED', {
      infer: true,
    });
    this.digestPredictions = this.config.get('AI_DIGEST_PREDICTIONS', {
      infer: true,
    });
  }
}
