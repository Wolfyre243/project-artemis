import { defineRelations } from 'drizzle-orm';
import * as schema from './schema';

export const relations = defineRelations(schema, (r) => ({
  sector: {
    tickers: r.many.ticker(),
    snapshots: r.many.sectorSnapshot(),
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
  },
  news: {
    tickerNews: r.many.tickerNews(),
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
}));
