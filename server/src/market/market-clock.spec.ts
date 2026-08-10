import {
  getSession,
  isEarlyClose,
  isTradingDay,
  toEastern,
} from './market-clock';
import { MARKET_EARLY_CLOSES, MARKET_HOLIDAYS } from './market-holidays';

/** All fixtures are UTC instants, so the ET conversion is what is under test. */
const at = (iso: string): Date => new Date(iso);

describe('market-clock', () => {
  describe('session boundaries during EDT (UTC-4)', () => {
    // Monday 10 August 2026.
    it('is closed before 04:00 ET', () => {
      expect(getSession(at('2026-08-10T07:59:00Z'))).toBe('closed'); // 03:59 ET
    });

    it('opens the premarket at 04:00 ET', () => {
      expect(getSession(at('2026-08-10T08:00:00Z'))).toBe('premarket');
    });

    it('is still premarket one minute before the bell', () => {
      expect(getSession(at('2026-08-10T13:29:00Z'))).toBe('premarket'); // 09:29 ET
    });

    it('is regular from the 09:30 bell', () => {
      expect(getSession(at('2026-08-10T13:30:00Z'))).toBe('regular');
    });

    it('is regular one minute before the close', () => {
      expect(getSession(at('2026-08-10T19:59:00Z'))).toBe('regular'); // 15:59 ET
    });

    it('flips to after-hours at 16:00 ET', () => {
      expect(getSession(at('2026-08-10T20:00:00Z'))).toBe('afterhours');
    });

    it('closes at 20:00 ET', () => {
      expect(getSession(at('2026-08-11T00:00:00Z'))).toBe('closed');
      expect(getSession(at('2026-08-10T23:59:00Z'))).toBe('afterhours'); // 19:59 ET
    });
  });

  describe('daylight saving', () => {
    // The same wall-clock ET boundary sits at a different UTC instant in winter;
    // if the implementation hardcoded an offset, one of these two would fail.
    it('opens at 14:30 UTC in January (EST, UTC-5)', () => {
      expect(getSession(at('2026-01-05T14:29:00Z'))).toBe('premarket');
      expect(getSession(at('2026-01-05T14:30:00Z'))).toBe('regular');
    });

    it('opens at 13:30 UTC in August (EDT, UTC-4)', () => {
      expect(getSession(at('2026-08-10T13:29:00Z'))).toBe('premarket');
      expect(getSession(at('2026-08-10T13:30:00Z'))).toBe('regular');
    });

    it('reports the ET calendar date, not the UTC one', () => {
      // 01:00 UTC on the 11th is still the evening of the 10th in New York.
      expect(toEastern(at('2026-08-11T01:00:00Z')).date).toBe('2026-08-10');
    });
  });

  describe('non-trading days', () => {
    it('treats Saturday and Sunday as closed', () => {
      expect(isTradingDay(at('2026-08-08T18:00:00Z'))).toBe(false); // Sat
      expect(isTradingDay(at('2026-08-09T18:00:00Z'))).toBe(false); // Sun
      expect(getSession(at('2026-08-08T18:00:00Z'))).toBe('closed');
    });

    it('treats an observed holiday as closed even on a weekday', () => {
      // 4 July 2026 is a Saturday, so the Friday is the observed holiday.
      expect(isTradingDay(at('2026-07-03T18:00:00Z'))).toBe(false);
      expect(getSession(at('2026-07-03T18:00:00Z'))).toBe('closed');
    });

    it('trades normally on an ordinary weekday', () => {
      expect(isTradingDay(at('2026-08-10T18:00:00Z'))).toBe(true);
    });
  });

  describe('early closes', () => {
    // Friday 27 November 2026, EST: regular ends 13:00, after-hours 17:00.
    it('is regular before 13:00 ET', () => {
      expect(isEarlyClose(at('2026-11-27T17:30:00Z'))).toBe(true);
      expect(getSession(at('2026-11-27T17:30:00Z'))).toBe('regular'); // 12:30 ET
    });

    it('is after-hours from 13:00 ET', () => {
      expect(getSession(at('2026-11-27T18:00:00Z'))).toBe('afterhours');
    });

    it('closes at 17:00 ET rather than 20:00', () => {
      expect(getSession(at('2026-11-27T21:59:00Z'))).toBe('afterhours'); // 16:59 ET
      expect(getSession(at('2026-11-27T22:00:00Z'))).toBe('closed'); // 17:00 ET
    });

    it('keeps the full session on a normal day', () => {
      expect(isEarlyClose(at('2026-11-30T18:00:00Z'))).toBe(false);
      expect(getSession(at('2026-11-30T18:00:00Z'))).toBe('regular');
    });
  });

  describe('holiday table sanity', () => {
    const weekdayOf = (date: string): string =>
      toEastern(new Date(`${date}T17:00:00Z`)).weekday;

    it('lists no holiday that falls on a weekend', () => {
      const weekendHolidays = [...MARKET_HOLIDAYS].filter((date) =>
        ['Sat', 'Sun'].includes(weekdayOf(date)),
      );
      expect(weekendHolidays).toEqual([]);
    });

    it('lists no early close that falls on a weekend or full holiday', () => {
      const invalid = [...MARKET_EARLY_CLOSES].filter(
        (date) =>
          ['Sat', 'Sun'].includes(weekdayOf(date)) || MARKET_HOLIDAYS.has(date),
      );
      expect(invalid).toEqual([]);
    });
  });
});
