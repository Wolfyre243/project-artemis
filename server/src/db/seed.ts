import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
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
          symbol,
        },
      });
  }
  console.log('✅ Seeded tickers successfully.');

  // Seed rules
  for (const rule of defaultRules) {
    await db
      .insert(schema.rule)
      .values({
        name: rule.name,
        params: rule.params,
        cooldownSeconds: rule.cooldownSeconds,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: schema.rule.id,
        set: {
          ...rule,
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
