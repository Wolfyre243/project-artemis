/** Deterministic, templated alerts. */
export const ALERTS_QUEUE = 'alerts';

/** Periodic summary of recent activity. */
export const DIGEST_QUEUE = 'digest';

/**
 * Reserved for the Phase 2 RAG digest worker. Registered now so the routing
 * seam exists, but nothing is enqueued onto it yet — a queue with no consumer
 * is a memory leak, so `ai`-tier signals fall back to the templated alert.
 */
export const AI_DIGEST_QUEUE = 'ai-digest';

export const TEMPLATE_ALERT_JOB = 'template-alert';

/** Both digests share a queue and are told apart by job name. */
export const DIGEST_JOB = 'digest';
export const HOURLY_DIGEST_JOB = 'hourly-digest';

export interface TemplateAlertJob {
  signalId: string;
}
