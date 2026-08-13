import type {
  Bar,
  SignalDirection,
  SignalMetrics,
  SignalSourcePath,
} from '@artemis/shared';
import type { NewsPoint, TradePoint } from '@/state/market-state.service';
import type { rule as ruleTable } from '@/db/schema';

/** A `rule` row as loaded from Postgres. */
export type RuleDefinition = typeof ruleTable.$inferSelect;

/**
 * Everything an evaluator may read. Assembled once per evaluation pass and
 * shared by every rule, so N rules cost one Redis read rather than N.
 *
 * Series are oldest-first. Evaluators slice them down to their own window;
 * the context holds the widest window any active rule asked for.
 */
export interface RuleContext {
  symbol: string;
  /** Evaluation instant, so every rule in a pass agrees on "now". */
  now: number;
  sourcePath: SignalSourcePath;
  trades: readonly TradePoint[];
  /** 1-minute bars, for indicators that need more history than the tick window. */
  bars: readonly Bar[];
  news: readonly NewsPoint[];
  /** Off-watchlist mentions counted over the broad-scan window. */
  mentionCount: number;
  latestPrice: number | null;
  /**
   * The AI layer's current 0-100 read, or null when it has none.
   *
   * A number rather than text, on purpose: this is the only route by which model
   * output reaches a rule, and a numeric channel keeps `signal.metrics` as
   * auditable as every other rule's. Null whenever the AI layer is off, which is
   * why the evaluator that reads it does not fire in that configuration.
   */
  aiConviction: number | null;
}

/** What an evaluator returns when its condition is met. */
export interface RuleResult {
  direction: SignalDirection;
  /** The values that tripped the rule, persisted onto the signal row. */
  metrics: SignalMetrics;
}

/**
 * A pure function over the context. Returns null for "no opinion" — either the
 * condition did not hold, or there was not enough data to say. The gate treats
 * both identically.
 */
export type RuleEvaluator = (
  context: RuleContext,
  params: unknown,
) => RuleResult | null;

/** Registry entry: the evaluator plus how the engine should schedule it. */
export interface RuleEvaluatorEntry {
  evaluate: RuleEvaluator;
  /**
   * True for price-derived rules. Outside the regular session the tape is thin
   * enough that percentage moves and volume ratios are mostly artefacts, so
   * these are skipped unless EVALUATE_OUTSIDE_REGULAR_SESSION is set.
   */
  requiresRegularSession: boolean;
  /** Widest lookback this rule's params imply, used to size the context. */
  lookbackMinutes: (params: unknown) => number;
}

/** A rule that fired, before the cooldown gate has had a say. */
export interface TriggeredRule {
  rule: RuleDefinition;
  result: RuleResult;
}
