import {
  escapeMarkdownV2,
  formatAlert,
  type AlertInput,
} from './alert.formatter';

const baseSignal: AlertInput = {
  symbol: 'AAPL',
  ruleName: '5min pct move',
  ruleType: 'pct_move',
  direction: 'bullish',
  sourcePath: 'price',
  triggeredAt: new Date('2026-08-10T13:45:00.000Z'),
  metrics: {
    percentMove: 3.42,
    windowMinutes: 5,
    firstPrice: 300,
    lastPrice: 310.26,
  },
};

describe('escapeMarkdownV2', () => {
  it('escapes every character Telegram treats as markup', () => {
    expect(escapeMarkdownV2('a_b*c[d]e(f)g~h`i>j#k+l-m=n|o{p}q.r!s')).toBe(
      'a\\_b\\*c\\[d\\]e\\(f\\)g\\~h\\`i\\>j\\#k\\+l\\-m\\=n\\|o\\{p\\}q\\.r\\!s',
    );
  });

  it('escapes backslashes so they are not read as escapes themselves', () => {
    expect(escapeMarkdownV2('a\\b')).toBe('a\\\\b');
  });

  it('leaves ordinary text untouched', () => {
    expect(escapeMarkdownV2('AAPL surged today')).toBe('AAPL surged today');
  });
});

describe('formatAlert', () => {
  it('leads with direction and symbol', () => {
    expect(formatAlert(baseSignal)).toMatch(/^🟢 BULLISH \*AAPL\*/);
  });

  it('renders a percentage move with an explicit sign', () => {
    expect(formatAlert(baseSignal)).toContain('\\+3\\.42%');
  });

  it('renders a negative move', () => {
    const message = formatAlert({
      ...baseSignal,
      direction: 'bearish',
      metrics: { ...baseSignal.metrics, percentMove: -4.1 },
    });
    expect(message).toMatch(/^🔴 BEARISH/);
    expect(message).toContain('\\-4\\.10%');
  });

  it('escapes the rule name, so a dot in it cannot break the message', () => {
    const message = formatAlert({ ...baseSignal, ruleName: 'Move > 3.0%' });
    expect(message).toContain('Move \\> 3\\.0%');
  });

  it('formats volume ratio rules with their own fields', () => {
    const message = formatAlert({
      ...baseSignal,
      ruleName: 'Volume spike',
      ruleType: 'volume_ratio',
      direction: 'neutral',
      metrics: { volumeRatio: 2.5, currentVolume: 5000, baselineVolume: 2000 },
    });
    expect(message).toContain('⚪ NEUTRAL');
    expect(message).toContain('2\\.50× average');
  });

  it('formats RSI rules', () => {
    const message = formatAlert({
      ...baseSignal,
      ruleName: 'RSI extreme',
      ruleType: 'rsi',
      direction: 'bearish',
      metrics: { rsi: 72.431, period: 14 },
    });
    expect(message).toContain('*RSI:* 72\\.4');
    expect(message).toContain('*Period:* 14');
  });

  it('reports missing metrics as n/a rather than undefined', () => {
    const message = formatAlert({
      ...baseSignal,
      ruleType: 'rsi',
      metrics: {},
    });
    expect(message).toContain('n/a');
    expect(message).not.toContain('undefined');
  });

  it('falls back to a generic body for an unknown rule type', () => {
    const message = formatAlert({
      ...baseSignal,
      ruleType: 'something_new',
      metrics: { customValue: 7 },
    });
    expect(message).toContain('*customValue:* 7');
  });

  it('includes the source path and timestamp', () => {
    const message = formatAlert(baseSignal);
    expect(message).toContain('price path');
    expect(message).toContain('2026\\-08\\-10T13:45:00\\.000Z');
  });
});
