import { defineRelations } from 'drizzle-orm';
import * as schema from './schema';

export const relations = defineRelations(schema, (r) => ({
  ticker: {
    tickerNews: r.many.tickerNews(),
    news: r.many.news({
      from: r.ticker.symbol.through(r.tickerNews.symbol),
      to: r.news.id.through(r.tickerNews.newsId),
    }),
  },
  news: {
    tickerNews: r.many.tickerNews(),
    tickers: r.many.ticker({
      from: r.news.id.through(r.tickerNews.newsId),
      to: r.ticker.symbol.through(r.tickerNews.symbol),
    }),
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
}));
