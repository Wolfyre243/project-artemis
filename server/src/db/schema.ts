import {
  AnyPgColumn,
  integer,
  primaryKey,
  real,
  text,
} from 'drizzle-orm/pg-core';
import { jsonb } from 'drizzle-orm/pg-core';
import {
  boolean,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { timestamps } from './column.helpers';

export const ticker = pgTable('ticker', {
  symbol: varchar('symbol', { length: 10 }).primaryKey(),
  isActive: boolean('is_active').notNull().default(true),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
});

export const rule = pgTable('rule', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  // type: ruleTypeEnum('type').notNull(),
  params: jsonb('params').notNull().$type<Record<string, unknown>>(),
  // tier: ruleTierEnum('tier').notNull().default('template'),
  cooldownSeconds: integer('cooldown_seconds').notNull().default(300),
  isActive: boolean('is_active').notNull().default(true),
});

export const news = pgTable('news', {
  id: uuid('id').defaultRandom().primaryKey(),
  // ticker: varchar('ticker', { length: 10 }).notNull(),
  headline: text('headline').notNull(),
  url: text('url'),
  sourceId: uuid('source_id').references((): AnyPgColumn => source.id, {
    onDelete: 'cascade',
    onUpdate: 'cascade',
  }),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
  sentimentScore: real('sentiment_score'),
  ...timestamps,
});

export const source = pgTable('source', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  ...timestamps,
});

// Conjunction table for ticker to news
export const tickerNews = pgTable(
  'ticker_news',
  {
    symbol: varchar('symbol', { length: 10 })
      .notNull()
      .references(() => ticker.symbol, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    newsId: uuid('news_id')
      .notNull()
      .references(() => news.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    ...timestamps,
  },
  (table) => [
    primaryKey({
      columns: [table.symbol, table.newsId],
    }),
  ],
);
