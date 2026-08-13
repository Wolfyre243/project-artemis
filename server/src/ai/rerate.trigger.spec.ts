import {
  rerateTrigger,
  TRIGGER_LABEL,
  type RerateCandidate,
} from './rerate.trigger';

const THRESHOLDS = { scoreDelta: 15, minimumCatalystConfidence: 0.6 };

/** A ticker the AI rates as a mild buy, with nothing else going on. */
const candidate = (
  overrides: Partial<RerateCandidate> = {},
): RerateCandidate => ({
  symbol: 'NVDA',
  score: 65,
  aiScore: 70,
  aiRating: 'buy',
  recentCatalysts: [],
  recentDirections: [],
  ...overrides,
});

describe('rerate trigger', () => {
  it('does not fire when nothing has changed', () => {
    // The common case, and the one that keeps this affordable: most tracked
    // symbols cost nothing on most passes.
    expect(rerateTrigger(candidate(), THRESHOLDS)).toBeUndefined();
  });

  describe('score divergence', () => {
    it('fires once the two readings are far enough apart', () => {
      expect(rerateTrigger(candidate({ score: 40 }), THRESHOLDS)).toBe(
        'score_divergence',
      );
    });

    it('is inclusive at the threshold', () => {
      expect(rerateTrigger(candidate({ score: 55 }), THRESHOLDS)).toBe(
        'score_divergence',
      );
    });

    it('does not fire just inside the threshold', () => {
      expect(
        rerateTrigger(candidate({ score: 56 }), THRESHOLDS),
      ).toBeUndefined();
    });

    it('fires on divergence in either direction', () => {
      expect(rerateTrigger(candidate({ score: 90 }), THRESHOLDS)).toBe(
        'score_divergence',
      );
    });

    it('does not fire when the deterministic score does not exist yet', () => {
      // A never-evaluated ticker has nothing to diverge from.
      expect(
        rerateTrigger(candidate({ score: null }), THRESHOLDS),
      ).toBeUndefined();
    });
  });

  describe('material catalyst', () => {
    it('fires on a confident earnings report', () => {
      expect(
        rerateTrigger(
          candidate({
            recentCatalysts: [{ catalyst: 'earnings', confidence: 0.8 }],
          }),
          THRESHOLDS,
        ),
      ).toBe('material_catalyst');
    });

    it('outranks a divergence that is also present', () => {
      // An earnings miss is a reason to re-read the company regardless of what
      // the scores currently say, so it is the reason reported.
      expect(
        rerateTrigger(
          candidate({
            score: 20,
            recentCatalysts: [{ catalyst: 'guidance', confidence: 0.9 }],
          }),
          THRESHOLDS,
        ),
      ).toBe('material_catalyst');
    });

    it('ignores a catalyst the model was unsure about', () => {
      expect(
        rerateTrigger(
          candidate({
            recentCatalysts: [{ catalyst: 'mna', confidence: 0.3 }],
          }),
          THRESHOLDS,
        ),
      ).toBeUndefined();
    });

    it('ignores a catalyst that changes how a stock trades, not what it is worth', () => {
      expect(
        rerateTrigger(
          candidate({
            recentCatalysts: [{ catalyst: 'analyst', confidence: 0.95 }],
          }),
          THRESHOLDS,
        ),
      ).toBeUndefined();
    });
  });

  describe('direction flip', () => {
    it('fires when recent signals mostly contradict a buy rating', () => {
      // The case divergence alone misses: `score` decays toward 50 as evidence
      // ages, so a symbol the rules turned against can sit inside the band while
      // every recent signal disagrees.
      expect(
        rerateTrigger(
          candidate({
            recentDirections: ['bearish', 'bearish', 'bullish'],
          }),
          THRESHOLDS,
        ),
      ).toBe('direction_flip');
    });

    it('ignores one contrary print', () => {
      expect(
        rerateTrigger(
          candidate({ recentDirections: ['bearish', 'bullish', 'bullish'] }),
          THRESHOLDS,
        ),
      ).toBeUndefined();
    });

    it('does not count neutral signals toward the majority', () => {
      expect(
        rerateTrigger(
          candidate({
            recentDirections: ['bearish', 'neutral', 'neutral', 'bullish'],
          }),
          THRESHOLDS,
        ),
      ).toBeUndefined();
    });

    it('does not fire when the AI is not already bullish', () => {
      // Bearish signals agreeing with a hold rating is not a contradiction.
      expect(
        rerateTrigger(
          candidate({
            aiRating: 'hold',
            recentDirections: ['bearish', 'bearish'],
          }),
          THRESHOLDS,
        ),
      ).toBeUndefined();
    });

    it('does not fire when there are no directional signals at all', () => {
      expect(
        rerateTrigger(
          candidate({ recentDirections: ['neutral', 'neutral'] }),
          THRESHOLDS,
        ),
      ).toBeUndefined();
    });
  });

  it('has a human-readable label for every trigger', () => {
    expect(Object.keys(TRIGGER_LABEL).sort()).toEqual([
      'direction_flip',
      'material_catalyst',
      'score_divergence',
    ]);
  });
});
