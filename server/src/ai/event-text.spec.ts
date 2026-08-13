import type { Bar } from '@artemis/shared';
import {
  buildEventText,
  describePrice,
  type EventTextInput,
} from './event-text';

/** One 1-minute bar. Only the OHLCV fields matter to the description. */
const bar = (
  openTime: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
): Bar => ({
  symbol: 'NVDA',
  interval: '1m',
  openTime,
  open,
  high,
  low,
  close,
  volume,
  source: 'alpaca',
});

const input = (overrides: Partial<EventTextInput> = {}): EventTextInput => ({
  symbol: 'NVDA',
  ruleName: '5min pct move',
  ruleType: 'pct_move',
  direction: 'bullish',
  sourcePath: 'price',
  triggeredAt: new Date('2026-08-13T14:35:00Z'),
  metrics: { percentMove: 3.42, windowMinutes: 5 },
  bars: [bar(1, 100, 104, 99, 103, 5_000), bar(2, 103, 106, 102, 105, 7_000)],
  headlines: [
    {
      headline: 'NVIDIA lifts data-centre outlook',
      publishedAt: new Date('2026-08-13T14:20:00Z'),
    },
  ],
  sectorSlug: 'technology',
  ...overrides,
});

describe('event-text', () => {
  describe('buildEventText', () => {
    it('is deterministic for identical input', () => {
      // Retrieval depends on this. The same event has to embed to the same
      // vector, or "similar past events" becomes similar to something else.
      expect(buildEventText(input())).toBe(buildEventText(input()));
    });

    it('names the symbol, rule, direction and path', () => {
      const text = buildEventText(input());
      expect(text).toContain('NVDA (technology)');
      expect(text).toContain('bullish signal from rule "5min pct move"');
      expect(text).toContain('via the price path');
    });

    it('renders the metrics that tripped the rule', () => {
      expect(buildEventText(input())).toContain(
        'metrics: percentMove=3.420, windowMinutes=5',
      );
    });

    it('says so plainly when there is no bar history', () => {
      // A discovered symbol whose backfill has not landed. Implying the price
      // was flat would be worse than admitting the window is empty.
      expect(buildEventText(input({ bars: [] }))).toContain(
        'price: no bar history available',
      );
    });

    it('says so plainly when there are no headlines', () => {
      expect(buildEventText(input({ headlines: [] }))).toContain(
        'recent headlines: none',
      );
    });

    it('caps the headlines it includes', () => {
      const headlines = Array.from({ length: 8 }, (_, index) => ({
        headline: `headline ${index}`,
        publishedAt: new Date('2026-08-13T14:00:00Z'),
      }));

      const text = buildEventText(input({ headlines }));
      expect(text).toContain('headline 2');
      expect(text).not.toContain('headline 3');
    });

    it('omits the sector when the symbol is unclassified', () => {
      expect(buildEventText(input({ sectorSlug: null }))).toContain('NVDA: ');
    });
  });

  describe('describePrice', () => {
    it('reports the move, the range and the total volume', () => {
      expect(describePrice(input().bars)).toBe(
        '100.00 → 105.00 (+5.00%) over 2 1m bars, range 99.00-106.00, volume 12000',
      );
    });

    it('returns null for an empty window rather than a zero move', () => {
      expect(describePrice([])).toBeNull();
    });

    it('returns null when the first open is non-positive', () => {
      // A zero denominator would be Infinity, and the null contract exists so a
      // confident number is never computed from nothing.
      expect(describePrice([bar(1, 0, 1, 0, 1, 10)])).toBeNull();
    });

    it('signs a negative move without a plus', () => {
      const falling = [bar(1, 100, 100, 90, 95, 100)];
      expect(describePrice(falling)).toContain('(-5.00%)');
    });
  });
});
