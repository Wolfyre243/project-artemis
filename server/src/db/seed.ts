import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

const defaultTickers = ['AAPL', 'MSFT', 'GOOGL', 'TSLA', 'NVDA'];

/**
 * The GICS sectors, plus an `unknown` bucket so a ticker whose sector could not
 * be resolved is still allocatable rather than silently dropped.
 *
 * `candidateQuota` is the ceiling on discovered candidates per sector. The
 * defaults are deliberately uniform: the point of the quota is breadth, and
 * pre-judging which industries deserve more slots would defeat it. `unknown`
 * gets a small quota so unclassified symbols cannot crowd out classified ones.
 */
const defaultSectors = [
  { slug: 'technology', name: 'Technology', candidateQuota: 12 },
  { slug: 'healthcare', name: 'Healthcare', candidateQuota: 12 },
  { slug: 'financials', name: 'Financials', candidateQuota: 12 },
  {
    slug: 'consumer-discretionary',
    name: 'Consumer Discretionary',
    candidateQuota: 12,
  },
  { slug: 'consumer-staples', name: 'Consumer Staples', candidateQuota: 12 },
  { slug: 'energy', name: 'Energy', candidateQuota: 12 },
  { slug: 'industrials', name: 'Industrials', candidateQuota: 12 },
  { slug: 'materials', name: 'Materials', candidateQuota: 12 },
  { slug: 'real-estate', name: 'Real Estate', candidateQuota: 12 },
  { slug: 'utilities', name: 'Utilities', candidateQuota: 12 },
  {
    slug: 'communication-services',
    name: 'Communication Services',
    candidateQuota: 12,
  },
  { slug: 'unknown', name: 'Unclassified', candidateQuota: 5 },
];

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
    // Unlike `volume_ratio`, which compares a bucket against the buckets just
    // before it, this compares against the median of every comparable window
    // in the bar history — so a stock that has been heavy all session still
    // reads as heavy instead of normalising itself away.
    name: 'Relative volume (RVOL)',
    type: 'relative_volume' as const,
    params: { windowMinutes: 15, minimumSamples: 6, rvolThreshold: 3.0 },
    tier: 'template' as const,
    cooldownSeconds: 900,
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
  {
    // The only rule whose input comes from a model, and the only seeded rule on
    // the `ai` tier — so this is what exercises the RAG digest worker. It reads
    // a number the AI layer publishes to Redis, never text, and it simply never
    // fires when AI_ENABLED=false because there is no number to read.
    //
    // The thresholds are wide: a conviction has to be near an extreme before it
    // is worth a signal, since a mid-range reading is exactly the case where the
    // model has no strong view.
    name: 'AI conviction extreme',
    type: 'ai_conviction' as const,
    params: { bullishThreshold: 80, bearishThreshold: 20 },
    tier: 'ai' as const,
    // Long, because a conviction changes on the half-hourly re-rate at most and
    // re-alerting on an unchanged view would be pure noise.
    cooldownSeconds: 21600,
  },
];

async function seed() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }

  const db = drizzle(databaseUrl);

  // Seed sectors first: `ticker.sector_id` points at them, and the discovery
  // scans assume every sector slug they classify into already exists.
  for (const sector of defaultSectors) {
    await db
      .insert(schema.sector)
      .values({
        slug: sector.slug,
        name: sector.name,
        candidateQuota: sector.candidateQuota,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: schema.sector.slug,
        set: {
          name: sector.name,
          candidateQuota: sector.candidateQuota,
          isActive: true,
        },
      });
  }
  console.log('✅ Seeded sectors successfully.');

  // Seed tickers. These are the bootstrap watchlist; `UniverseService`
  // reconciles the `WATCHLIST` env var into the same rows at every boot, so
  // this only has to cover a database that has never been started.
  for (const symbol of defaultTickers) {
    await db
      .insert(schema.ticker)
      .values({
        symbol,
        isActive: true,
        origin: 'watchlist',
        ingestTier: 'stream',
      })
      .onConflictDoUpdate({
        target: schema.ticker.symbol,
        set: {
          isActive: true,
          origin: 'watchlist',
          ingestTier: 'stream',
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
