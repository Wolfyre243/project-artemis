/** Deterministic, templated alerts. */
export const ALERTS_QUEUE = 'alerts';

/** Periodic summary of recent activity. */
export const DIGEST_QUEUE = 'digest';

/**
 * The Phase 2 RAG digest worker's queue: one job per `ai`-tier signal, each
 * producing a retrieval-augmented Telegram message. Failure on this queue is not
 * fatal — the worker enqueues the templated alert instead, so an LLM outage
 * degrades the message rather than losing it.
 */
export const AI_DIGEST_QUEUE = 'ai-digest';

/**
 * Everything else the AI layer does: reading articles, describing an emerging
 * theme, revisiting a rating. One queue rather than three because BullMQ binds a
 * worker to a queue and these all share the same concurrency and cost budget.
 */
export const AI_INTEL_QUEUE = 'ai-intel';

export const TEMPLATE_ALERT_JOB = 'template-alert';

/**
 * A pre-rendered Telegram message from the AI layer.
 *
 * Routed through the alerts queue rather than sent directly so there stays
 * exactly one rate limiter in front of Telegram. Two independent limiters would
 * each stay under the per-chat ceiling and jointly exceed it.
 */
export const AI_MESSAGE_JOB = 'ai-message';

/** Both digests share a queue and are told apart by job name. */
export const DIGEST_JOB = 'digest';
export const HOURLY_DIGEST_JOB = 'hourly-digest';

export const AI_DIGEST_JOB = 'ai-digest';
export const ARTICLE_INTEL_JOB = 'article-intel';
export const THEME_SCAN_JOB = 'theme-scan';
export const TICKER_RERATE_JOB = 'ticker-rerate';

/**
 * An AI-written digest of one time window.
 *
 * Shares `AI_DIGEST_QUEUE` with the per-signal digest because both are LLM
 * calls under the same concurrency limit and the same cost budget, and both
 * fall back to a deterministic message on failure.
 */
export const WINDOW_DIGEST_JOB = 'window-digest';

export interface TemplateAlertJob {
  signalId: string;
}

export interface AiMessageJob {
  /** Already-escaped MarkdownV2. The worker only forwards it. */
  text: string;
  /**
   * The symbol this message is about, when it is about one.
   *
   * Present so the global per-symbol notify cooldown can key on it. Absent for
   * market-wide messages — a theme scan naming eight symbols is about none of
   * them in particular and must not be suppressed by any one of their
   * cooldowns.
   */
  symbol?: string;
}

export interface AiDigestJob {
  signalId: string;
}

export interface DigestJob {
  /**
   * Render the deterministic digest without offering it to the AI layer first.
   *
   * Set only by the AI window-digest worker when its own attempt failed —
   * without it the two workers would hand the same window back and forth.
   */
  force?: boolean;
}

export interface WindowDigestJob {
  kind: 'interval' | 'hourly';
  /** Epoch milliseconds; the window the digest covers. */
  since: number;
  until: number;
}

export interface ArticleIntelJob {
  newsIds: string[];
}
