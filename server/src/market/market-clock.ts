import { MARKET_EARLY_CLOSES, MARKET_HOLIDAYS } from './market-holidays';

/**
 * US equity trading sessions.
 *
 * `regular` is the only session with reliable liquidity; the price rule path is
 * gated on it by default so overnight and thin pre/post prints do not trip
 * percentage-move or volume-ratio rules. The news path is not gated — headlines
 * break at any hour.
 */
export type MarketSession = 'closed' | 'premarket' | 'regular' | 'afterhours';

/** Minutes since midnight ET for each session boundary. */
const PREMARKET_OPEN = 4 * 60; // 04:00
const REGULAR_OPEN = 9 * 60 + 30; // 09:30
const REGULAR_CLOSE = 16 * 60; // 16:00
const AFTERHOURS_CLOSE = 20 * 60; // 20:00
const EARLY_REGULAR_CLOSE = 13 * 60; // 13:00
const EARLY_AFTERHOURS_CLOSE = 17 * 60; // 17:00

/**
 * Formatting in the exchange's own timezone is what makes DST a non-issue: the
 * ICU database knows when America/New_York is EST vs EDT, so the boundaries
 * above are always wall-clock ET without any offset arithmetic here.
 */
const EASTERN_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});

export interface EasternTime {
  /** `YYYY-MM-DD` in ET. */
  date: string;
  /** `Sun` … `Sat` in ET. */
  weekday: string;
  /** Minutes since local midnight in ET. */
  minutes: number;
}

/** Decomposes an instant into the ET wall-clock fields the rules care about. */
export function toEastern(date: Date): EasternTime {
  const parts = EASTERN_FORMATTER.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  const hour = Number(lookup('hour'));
  const minute = Number(lookup('minute'));

  return {
    date: `${lookup('year')}-${lookup('month')}-${lookup('day')}`,
    weekday: lookup('weekday'),
    minutes: hour * 60 + minute,
  };
}

/** True when the given instant falls on a weekday that is not a holiday. */
export function isTradingDay(date: Date = new Date()): boolean {
  const eastern = toEastern(date);
  if (eastern.weekday === 'Sat' || eastern.weekday === 'Sun') return false;
  return !MARKET_HOLIDAYS.has(eastern.date);
}

/** True when the session ends at 13:00 ET rather than 16:00. */
export function isEarlyClose(date: Date = new Date()): boolean {
  return MARKET_EARLY_CLOSES.has(toEastern(date).date);
}

/** Which session the given instant falls in. */
export function getSession(date: Date = new Date()): MarketSession {
  if (!isTradingDay(date)) return 'closed';

  const { minutes } = toEastern(date);
  const earlyClose = isEarlyClose(date);
  const regularClose = earlyClose ? EARLY_REGULAR_CLOSE : REGULAR_CLOSE;
  const afterHoursClose = earlyClose
    ? EARLY_AFTERHOURS_CLOSE
    : AFTERHOURS_CLOSE;

  if (minutes < PREMARKET_OPEN) return 'closed';
  if (minutes < REGULAR_OPEN) return 'premarket';
  if (minutes < regularClose) return 'regular';
  if (minutes < afterHoursClose) return 'afterhours';
  return 'closed';
}

/** Convenience predicate for the price path's default gating. */
export function isRegularSession(date: Date = new Date()): boolean {
  return getSession(date) === 'regular';
}
