/**
 * NYSE/Nasdaq full-day closures and early closes, as `YYYY-MM-DD` in US Eastern
 * time.
 *
 * Kept as a static list rather than computed: the observance rules have
 * exceptions (Good Friday follows the ecclesiastical calendar, weekend holidays
 * shift in both directions) and a wrong date here silently suppresses or admits
 * a whole trading session. Extend this list each year.
 */
export const MARKET_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2025
  '2025-01-01', // New Year's Day
  '2025-01-09', // National Day of Mourning (President Carter)
  '2025-01-20', // Martin Luther King Jr. Day
  '2025-02-17', // Washington's Birthday
  '2025-04-18', // Good Friday
  '2025-05-26', // Memorial Day
  '2025-06-19', // Juneteenth
  '2025-07-04', // Independence Day
  '2025-09-01', // Labor Day
  '2025-11-27', // Thanksgiving
  '2025-12-25', // Christmas

  // 2026
  '2026-01-01', // New Year's Day
  '2026-01-19', // Martin Luther King Jr. Day
  '2026-02-16', // Washington's Birthday
  '2026-04-03', // Good Friday
  '2026-05-25', // Memorial Day
  '2026-06-19', // Juneteenth
  '2026-07-03', // Independence Day (observed; 4 July falls on a Saturday)
  '2026-09-07', // Labor Day
  '2026-11-26', // Thanksgiving
  '2026-12-25', // Christmas

  // 2027
  '2027-01-01', // New Year's Day
  '2027-01-18', // Martin Luther King Jr. Day
  '2027-02-15', // Washington's Birthday
  '2027-03-26', // Good Friday
  '2027-05-31', // Memorial Day
  '2027-06-18', // Juneteenth (observed; 19 June falls on a Saturday)
  '2027-07-05', // Independence Day (observed; 4 July falls on a Sunday)
  '2027-09-06', // Labor Day
  '2027-11-25', // Thanksgiving
  '2027-12-24', // Christmas (observed; 25 December falls on a Saturday)
]);

/**
 * Sessions that close at 13:00 ET instead of 16:00 (after-hours ends at 17:00).
 * Only dates that are certain are listed; a missing entry costs at most a few
 * hours of rule evaluation against a closed tape, which the staleness checks on
 * the price path already tolerate.
 */
export const MARKET_EARLY_CLOSES: ReadonlySet<string> = new Set([
  // 2025
  '2025-07-03', // Day before Independence Day
  '2025-11-28', // Day after Thanksgiving
  '2025-12-24', // Christmas Eve

  // 2026
  '2026-11-27', // Day after Thanksgiving
  '2026-12-24', // Christmas Eve

  // 2027
  '2027-11-26', // Day after Thanksgiving
]);
