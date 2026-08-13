import type { RuleContext } from '../rule.types';
import { aiConvictionEvaluator } from './ai-conviction.evaluator';

const PARAMS = { bullishThreshold: 80, bearishThreshold: 20 };

/** Only `aiConviction` matters here; the rest of the context is inert. */
const context = (aiConviction: number | null): RuleContext => ({
  symbol: 'NVDA',
  now: new Date('2026-08-13T14:00:00Z').getTime(),
  sourcePath: 'news',
  trades: [],
  bars: [],
  news: [],
  mentionCount: 0,
  latestPrice: null,
  aiConviction,
});

describe('ai-conviction evaluator', () => {
  it('fires bullish at the upper threshold', () => {
    const result = aiConvictionEvaluator.evaluate(context(80), PARAMS);
    expect(result?.direction).toBe('bullish');
  });

  it('fires bearish at the lower threshold', () => {
    const result = aiConvictionEvaluator.evaluate(context(20), PARAMS);
    expect(result?.direction).toBe('bearish');
  });

  it('does not fire in the middle, where the model has no strong view', () => {
    expect(aiConvictionEvaluator.evaluate(context(55), PARAMS)).toBeNull();
  });

  it('records only numbers in the metrics', () => {
    // The signal row has to stay as auditable as every other rule's, so no model
    // text may reach it.
    const result = aiConvictionEvaluator.evaluate(context(92), PARAMS);
    expect(result?.metrics).toEqual({
      aiConviction: 92,
      bullishThreshold: 80,
      bearishThreshold: 20,
    });
  });

  it('returns null when the AI has no opinion on record', () => {
    // The state whenever AI_ENABLED=false, or the AI has never looked at this
    // symbol. Absent data means no opinion, not a neutral reading.
    expect(aiConvictionEvaluator.evaluate(context(null), PARAMS)).toBeNull();
  });

  it('is not session-gated, because a view is not a reading of the tape', () => {
    expect(aiConvictionEvaluator.requiresRegularSession).toBe(false);
  });

  it('rejects thresholds that cross over', () => {
    expect(() =>
      aiConvictionEvaluator.lookbackMinutes({
        bullishThreshold: 20,
        bearishThreshold: 80,
      }),
    ).toThrow();
  });

  it('applies its defaults when params are empty', () => {
    expect(aiConvictionEvaluator.lookbackMinutes({})).toBe(1);
    expect(aiConvictionEvaluator.evaluate(context(90), {})?.direction).toBe(
      'bullish',
    );
  });
});
