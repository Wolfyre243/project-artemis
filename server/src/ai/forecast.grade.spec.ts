import { gradeForecast, hitRate, resolutionDue } from './forecast.grade';

describe('gradeForecast', () => {
  it('scores a bullish call that rose as a hit', () => {
    const result = gradeForecast(100, 105, 'bullish');

    expect(result?.realizedPercent).toBeCloseTo(5);
    expect(result?.directionalHit).toBe(true);
  });

  it('scores a bullish call that fell as a miss', () => {
    const result = gradeForecast(100, 95, 'bullish');

    expect(result?.realizedPercent).toBeCloseTo(-5);
    expect(result?.directionalHit).toBe(false);
  });

  it('scores a bearish call that fell as a hit', () => {
    expect(gradeForecast(100, 92, 'bearish')?.directionalHit).toBe(true);
  });

  it('does not credit a direction for a move inside the dead band', () => {
    // Without it, a bullish call scores a hit on two basis points of drift
    // that had nothing to do with the thesis.
    expect(gradeForecast(100, 100.1, 'bullish')?.directionalHit).toBe(false);
  });

  it('credits a neutral call when the price barely moved', () => {
    expect(gradeForecast(100, 100.1, 'neutral')?.directionalHit).toBe(true);
  });

  it('does not credit a neutral call when the price moved', () => {
    expect(gradeForecast(100, 108, 'neutral')?.directionalHit).toBe(false);
  });

  it('returns null rather than dividing by a zero base price', () => {
    expect(gradeForecast(0, 105, 'bullish')).toBeNull();
    expect(gradeForecast(-5, 105, 'bullish')).toBeNull();
  });

  it('returns null for an unusable resolved price', () => {
    expect(gradeForecast(100, 0, 'bullish')).toBeNull();
    expect(gradeForecast(100, Number.NaN, 'bullish')).toBeNull();
  });
});

describe('resolutionDue', () => {
  it('counts trading days, so a Friday 1-day call is due on Monday', () => {
    // Grading it on Saturday would score it against a stale quote.
    const friday = new Date('2026-08-14T20:00:00.000Z');
    const due = resolutionDue(friday, 1);

    expect(due.getUTCDay()).toBe(1);
    expect(due.toISOString().slice(0, 10)).toBe('2026-08-17');
  });

  it('skips the weekend inside a 5-day horizon', () => {
    const monday = new Date('2026-08-10T20:00:00.000Z');
    const due = resolutionDue(monday, 5);

    // Five trading days from a Monday lands on the following Monday.
    expect(due.toISOString().slice(0, 10)).toBe('2026-08-17');
  });

  it('treats a zero or negative horizon as one trading day', () => {
    const monday = new Date('2026-08-10T20:00:00.000Z');

    expect(resolutionDue(monday, 0).getTime()).toBe(
      resolutionDue(monday, 1).getTime(),
    );
  });
});

describe('hitRate', () => {
  it('is the share of graded forecasts whose direction was right', () => {
    expect(
      hitRate([
        { directionalHit: true },
        { directionalHit: true },
        { directionalHit: false },
        { directionalHit: true },
      ]),
    ).toBeCloseTo(0.75);
  });

  it('ignores ungraded rows rather than counting them as misses', () => {
    expect(
      hitRate([
        { directionalHit: true },
        { directionalHit: null },
        { directionalHit: false },
      ]),
    ).toBeCloseTo(0.5);
  });

  it('has no rate when nothing has been graded', () => {
    // Returning 0 would read as "never right".
    expect(hitRate([])).toBeNull();
    expect(hitRate([{ directionalHit: null }])).toBeNull();
  });
});
