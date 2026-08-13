import { defineRelations } from 'drizzle-orm';
import * as schema from './schema';

export const relations = defineRelations(schema, (r) => ({
  sector: {
    tickers: r.many.ticker(),
    snapshots: r.many.sectorSnapshot(),
    themes: r.many.theme(),
  },
  sectorSnapshot: {
    sector: r.one.sector({
      from: r.sectorSnapshot.sectorId,
      to: r.sector.id,
    }),
  },
  ticker: {
    sector: r.one.sector({
      from: r.ticker.sectorId,
      to: r.sector.id,
    }),
    tickerNews: r.many.tickerNews(),
    news: r.many.news({
      from: r.ticker.symbol.through(r.tickerNews.symbol),
      to: r.news.id.through(r.tickerNews.newsId),
    }),
    signals: r.many.signal(),
    bars: r.many.bar(),
    recommendations: r.many.recommendation(),
    events: r.many.event(),
  },
  news: {
    tickerNews: r.many.tickerNews(),
    intel: r.one.articleIntel({
      from: r.news.id,
      to: r.articleIntel.newsId,
    }),
    tickers: r.many.ticker({
      from: r.news.id.through(r.tickerNews.newsId),
      to: r.ticker.symbol.through(r.tickerNews.symbol),
    }),
    source: r.one.source({
      from: r.news.sourceId,
      to: r.source.id,
    }),
  },
  source: {
    news: r.many.news(),
  },
  tickerNews: {
    ticker: r.one.ticker({
      from: r.tickerNews.symbol,
      to: r.ticker.symbol,
    }),
    news: r.one.news({
      from: r.tickerNews.newsId,
      to: r.news.id,
    }),
  },
  rule: {
    signals: r.many.signal(),
  },
  signal: {
    ticker: r.one.ticker({
      from: r.signal.symbol,
      to: r.ticker.symbol,
    }),
    rule: r.one.rule({
      from: r.signal.ruleId,
      to: r.rule.id,
    }),
    events: r.many.event(),
  },
  bar: {
    ticker: r.one.ticker({
      from: r.bar.symbol,
      to: r.ticker.symbol,
    }),
  },
  recommendation: {
    ticker: r.one.ticker({
      from: r.recommendation.symbol,
      to: r.ticker.symbol,
    }),
  },
  event: {
    ticker: r.one.ticker({
      from: r.event.symbol,
      to: r.ticker.symbol,
    }),
    signal: r.one.signal({
      from: r.event.signalId,
      to: r.signal.id,
    }),
  },
  articleIntel: {
    news: r.one.news({
      from: r.articleIntel.newsId,
      to: r.news.id,
    }),
    symbols: r.many.articleIntelSymbol(),
    intelThemes: r.many.articleIntelTheme(),
    themes: r.many.theme({
      from: r.articleIntel.id.through(r.articleIntelTheme.intelId),
      to: r.theme.id.through(r.articleIntelTheme.themeId),
    }),
  },
  articleIntelSymbol: {
    intel: r.one.articleIntel({
      from: r.articleIntelSymbol.intelId,
      to: r.articleIntel.id,
    }),
  },
  theme: {
    sector: r.one.sector({
      from: r.theme.sectorId,
      to: r.sector.id,
    }),
    intelThemes: r.many.articleIntelTheme(),
    snapshots: r.many.themeSnapshot(),
  },
  articleIntelTheme: {
    intel: r.one.articleIntel({
      from: r.articleIntelTheme.intelId,
      to: r.articleIntel.id,
    }),
    theme: r.one.theme({
      from: r.articleIntelTheme.themeId,
      to: r.theme.id,
    }),
  },
  themeSnapshot: {
    theme: r.one.theme({
      from: r.themeSnapshot.themeId,
      to: r.theme.id,
    }),
  },
}));
