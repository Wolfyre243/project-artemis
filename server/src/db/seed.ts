import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

const defaultTickers = ['AAPL', 'MSFT', 'GOOGL', 'TSLA', 'NVDA'];

const defaultRules = [
  {
    name: '5min pct move',
    type: 'pct_move' as const,
    params: { windowMinutes: 5, thresholdPercent: 3.0 },
    tier: 'template' as const,
    cooldownSeconds: 300,
  },
  {
    name: 'Volume spike',
    type: 'volume_ratio' as const,
    params: { windowMinutes: 20, ratioThreshold: 2.0 },
    tier: 'template' as const,
    cooldownSeconds: 300,
  },
  {
    name: 'RSI extreme',
    type: 'rsi' as const,
    params: { period: 14, oversoldThreshold: 30, overboughtThreshold: 70 },
    tier: 'template' as const,
    cooldownSeconds: 600,
  },
  {
    name: 'Headline cluster',
    type: 'headline_spike' as const,
    params: { windowMinutes: 15, headlineThreshold: 5 },
    tier: 'template' as const,
    cooldownSeconds: 300,
  },
  {
    // Fires for symbols the broad-market news scan keeps seeing, including
    // ones discovered off the watchlist.
    name: 'Broad-market mention spike',
    type: 'mention_spike' as const,
    params: { windowMinutes: 60, mentionThreshold: 3 },
    tier: 'template' as const,
    cooldownSeconds: 3600,
  },
];

async function seed() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }

  const db = drizzle(databaseUrl);

  // Seed tickers
  for (const symbol of defaultTickers) {
    await db
      .insert(schema.ticker)
      .values({ symbol, isActive: true })
      .onConflictDoUpdate({
        target: schema.ticker.symbol,
        set: {
          isActive: true,
        },
      });
  }
  console.log('✅ Seeded tickers successfully.');

  // Seed rules. `rule.id` is defaultRandom(), so it can never conflict — the
  // upsert targets the unique `rule.name` instead, which keeps reruns idempotent.
  for (const rule of defaultRules) {
    await db
      .insert(schema.rule)
      .values({
        name: rule.name,
        type: rule.type,
        params: rule.params,
        tier: rule.tier,
        cooldownSeconds: rule.cooldownSeconds,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: schema.rule.name,
        set: {
          type: rule.type,
          params: rule.params,
          tier: rule.tier,
          cooldownSeconds: rule.cooldownSeconds,
          // The seed describes the desired state, so a rule disabled by hand
          // (during testing, say) is re-enabled by re-seeding.
          isActive: true,
        },
      });
  }
  console.log('✅ Seeded rules successfully.');

  console.log('Database seeding complete.');
  process.exit(0);
}

seed().catch((err) => {
  console.error('Seeding failed:', err);
  process.exit(1);
});
