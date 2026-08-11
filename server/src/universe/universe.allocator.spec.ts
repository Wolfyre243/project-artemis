import { allocate, type AllocatableTicker } from './universe.allocator';

const sectors = [
  { slug: 'technology', candidateQuota: 2 },
  { slug: 'energy', candidateQuota: 2 },
  { slug: 'unknown', candidateQuota: 1 },
];

const candidate = (
  symbol: string,
  overrides: Partial<AllocatableTicker> = {},
): AllocatableTicker => ({
  symbol,
  origin: 'discovered',
  sectorSlug: 'technology',
  score: null,
  sectorRelativeScore: null,
  discoveredAt: null,
  ...overrides,
});

const watchlist = (symbol: string): AllocatableTicker =>
  candidate(symbol, { origin: 'watchlist', sectorSlug: null });

describe('allocate', () => {
  it('pins watchlist symbols to stream slots ahead of any candidate', () => {
    const result = allocate(
      [
        candidate('HOT', { score: 95 }),
        watchlist('AAPL'),
        candidate('WARM', { score: 90 }),
      ],
      sectors,
      { streamLimit: 2, pollLimit: 5 },
    );

    expect(result.stream).toContain('AAPL');
    expect(result.stream).toHaveLength(2);
    // The higher-scoring candidate takes the one remaining stream slot.
    expect(result.stream).toContain('HOT');
    expect(result.poll).toEqual(['WARM']);
  });

  it('never demotes a watchlist symbol, even with no score at all', () => {
    const result = allocate(
      [watchlist('AAPL'), candidate('HOT', { score: 99 })],
      sectors,
      { streamLimit: 1, pollLimit: 1 },
    );

    expect(result.stream).toEqual(['AAPL']);
    expect(result.dormant).not.toContain('AAPL');
  });

  it('stops one sector from consuming every slot', () => {
    const result = allocate(
      [
        candidate('TECH1', { score: 99 }),
        candidate('TECH2', { score: 98 }),
        candidate('TECH3', { score: 97 }),
        candidate('OIL1', { score: 60, sectorSlug: 'energy' }),
      ],
      sectors,
      { streamLimit: 10, pollLimit: 10 },
    );

    // technology's quota is 2, so the third tech name is blocked despite
    // outranking the energy name.
    expect(result.stream).toEqual(['TECH1', 'TECH2', 'OIL1']);
    expect(result.quotaBlocked).toEqual(['TECH3']);
    expect(result.dormant).toEqual(['TECH3']);
  });

  it('treats an unrecognised sector as closed rather than unlimited', () => {
    const result = allocate(
      [candidate('MYSTERY', { score: 99, sectorSlug: 'crypto-punks' })],
      sectors,
      { streamLimit: 10, pollLimit: 10 },
    );

    expect(result.stream).toEqual([]);
    expect(result.quotaBlocked).toEqual(['MYSTERY']);
  });

  it('files unclassified candidates under the unknown quota', () => {
    const result = allocate(
      [
        candidate('NOSECTOR1', { score: 99, sectorSlug: null }),
        candidate('NOSECTOR2', { score: 98, sectorSlug: null }),
      ],
      sectors,
      { streamLimit: 10, pollLimit: 10 },
    );

    expect(result.stream).toEqual(['NOSECTOR1']);
    expect(result.quotaBlocked).toEqual(['NOSECTOR2']);
  });

  it('overflows past both limits into dormant', () => {
    const result = allocate(
      [
        candidate('A', { score: 99 }),
        candidate('B', { score: 98 }),
        candidate('C', { score: 97, sectorSlug: 'energy' }),
      ],
      [{ slug: 'technology', candidateQuota: 9 }, ...sectors.slice(1)],
      { streamLimit: 1, pollLimit: 1 },
    );

    expect(result.stream).toEqual(['A']);
    expect(result.poll).toEqual(['B']);
    expect(result.dormant).toEqual(['C']);
  });

  it('prefers the sector-relative score over the raw score', () => {
    const result = allocate(
      [
        candidate('RAWHIGH', { score: 90, sectorRelativeScore: 55 }),
        candidate('RELHIGH', { score: 60, sectorRelativeScore: 95 }),
      ],
      sectors,
      { streamLimit: 1, pollLimit: 1 },
    );

    expect(result.stream).toEqual(['RELHIGH']);
  });

  it('ranks by distance from neutral, so bearish reads still earn slots', () => {
    const result = allocate(
      [
        candidate('MILDBULL', { score: 62 }),
        candidate('STRONGBEAR', { score: 8 }),
      ],
      sectors,
      { streamLimit: 1, pollLimit: 1 },
    );

    expect(result.stream).toEqual(['STRONGBEAR']);
  });

  it('gives unscored candidates the oldest-first turn, behind scored ones', () => {
    const result = allocate(
      [
        candidate('NEW', { discoveredAt: 2_000 }),
        candidate('OLD', { discoveredAt: 1_000 }),
      ],
      sectors,
      { streamLimit: 1, pollLimit: 1 },
    );

    expect(result.stream).toEqual(['OLD']);
    expect(result.poll).toEqual(['NEW']);
  });

  it('returns empty tiers for an empty universe', () => {
    const result = allocate([], sectors, { streamLimit: 5, pollLimit: 5 });

    expect(result).toEqual({
      stream: [],
      poll: [],
      dormant: [],
      quotaBlocked: [],
    });
  });
});
