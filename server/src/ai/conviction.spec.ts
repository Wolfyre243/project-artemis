import {
  calibrationFactor,
  computeConviction,
  type ConvictionInput,
  type ConvictionThresholds,
} from './conviction';
import type { Corroboration } from './corroboration';

const THRESHOLDS: ConvictionThresholds = {
  minimumIndependentSources: 3,
  minimumCitations: 2,
  halfLifeHours: 12,
};

const evidence = (overrides: Partial<Corroboration> = {}): Corroboration => ({
  independentSources: 3,
  distinctPublishers: 3,
  publishers: ['Reuters', 'Bloomberg', 'CNBC'],
  agreeing: 3,
  contradicting: 0,
  agreementRatio: 1,
  catalystKinds: ['contract'],
  freshestAgeHours: 0,
  articles: [],
  ...overrides,
});

const input = (overrides: Partial<ConvictionInput> = {}): ConvictionInput => ({
  modelConfidence: 0.9,
  corroboration: evidence(),
  resolvedCitations: 2,
  calibrationFactor: 1,
  ...overrides,
});

describe('computeConviction', () => {
  it('is the product of its factors when nothing is blocked', () => {
    const result = computeConviction(input(), THRESHOLDS);

    expect(result.blockers).toEqual([]);
    expect(result.conviction).toBeCloseTo(0.9);
  });

  it('does not give extra credit for exceeding a bar', () => {
    // Eight sources is not twice as convincing as four when three was enough;
    // the factor caps so one strong term cannot mask a weak one.
    const four = computeConviction(
      input({ corroboration: evidence({ independentSources: 4 }) }),
      THRESHOLDS,
    );
    const eight = computeConviction(
      input({ corroboration: evidence({ independentSources: 8 }) }),
      THRESHOLDS,
    );

    expect(eight.conviction).toBeCloseTo(four.conviction);
  });

  it('halves the freshness factor at the half-life', () => {
    const result = computeConviction(
      input({ corroboration: evidence({ freshestAgeHours: 12 }) }),
      THRESHOLDS,
    );

    expect(result.factors.freshness).toBeCloseTo(0.5);
  });

  it('floors freshness rather than letting age delete a case', () => {
    // Old evidence is weaker evidence, not absent evidence.
    const result = computeConviction(
      input({ corroboration: evidence({ freshestAgeHours: 500 }) }),
      THRESHOLDS,
    );

    expect(result.factors.freshness).toBe(0.5);
  });

  it('treats no directional reading as middling, not as agreement', () => {
    const result = computeConviction(
      input({
        corroboration: evidence({
          agreeing: 0,
          contradicting: 0,
          agreementRatio: null,
        }),
      }),
      THRESHOLDS,
    );

    expect(result.factors.consistency).toBeCloseTo(0.6);
  });

  it('refuses outright below the source floor', () => {
    const result = computeConviction(
      input({
        modelConfidence: 1,
        corroboration: evidence({ independentSources: 2, agreeing: 2 }),
      }),
      THRESHOLDS,
    );

    expect(result.blockers).toContain('too_few_sources');
    expect(result.conviction).toBe(0);
  });

  it('refuses when more sources disagree than agree', () => {
    const result = computeConviction(
      input({
        corroboration: evidence({
          agreeing: 1,
          contradicting: 2,
          agreementRatio: 1 / 3,
        }),
      }),
      THRESHOLDS,
    );

    expect(result.blockers).toContain('contradicted');
    expect(result.conviction).toBe(0);
  });

  it('refuses when too few citations survived validation', () => {
    // Inventing citations makes a verdict weaker, not stronger: only the ones
    // that resolved to a supplied article are counted.
    const result = computeConviction(
      input({ resolvedCitations: 1 }),
      THRESHOLDS,
    );

    expect(result.blockers).toContain('too_few_citations');
    expect(result.conviction).toBe(0);
  });

  it('reports every blocker rather than the first', () => {
    const result = computeConviction(
      input({
        resolvedCitations: 0,
        corroboration: evidence({
          independentSources: 1,
          agreeing: 0,
          contradicting: 1,
          agreementRatio: 0,
        }),
      }),
      THRESHOLDS,
    );

    expect(result.blockers).toEqual([
      'too_few_sources',
      'contradicted',
      'too_few_citations',
    ]);
  });

  it('clears a 0.80 bar exactly at the bar', () => {
    // The gate is `>=`, so a case that lands exactly on it must pass.
    const result = computeConviction(
      input({ modelConfidence: 0.8 }),
      THRESHOLDS,
    );

    expect(result.conviction).toBeCloseTo(0.8);
    expect(result.conviction >= 0.8).toBe(true);
  });

  it('treats a non-finite model confidence as zero rather than as certainty', () => {
    const result = computeConviction(
      input({ modelConfidence: Number.NaN }),
      THRESHOLDS,
    );

    expect(result.conviction).toBe(0);
  });
});

describe('calibrationFactor', () => {
  it('is exactly 1 below the sample floor', () => {
    // A hit rate over four forecasts is noise; scaling by it would present
    // noise as calibration.
    expect(calibrationFactor(4, 1, 20)).toBe(1);
    expect(calibrationFactor(19, 0.1, 20)).toBe(1);
  });

  it('is 1 for a coin-flip record once there is enough history', () => {
    expect(calibrationFactor(40, 0.5, 20)).toBeCloseTo(1);
  });

  it('rewards a good record, but only slightly', () => {
    expect(calibrationFactor(40, 0.9, 20)).toBeCloseTo(1.15);
  });

  it('penalises a bad record without zeroing it', () => {
    expect(calibrationFactor(40, 0, 20)).toBeCloseTo(0.6);
  });

  it('ignores a non-finite rate', () => {
    expect(calibrationFactor(40, Number.NaN, 20)).toBe(1);
  });
});
