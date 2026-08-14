import 'dotenv/config';
import { Pool } from 'pg';
import { headlineFingerprint } from '../news/headline-fingerprint';

/**
 * Fills `news.headline_fingerprint` on rows written before the column existed.
 *
 * Corroboration counts distinct fingerprints, and a null one is treated as its
 * own singleton cluster — safe, but it makes historic syndication look like
 * independent sourcing. Running this once after the migration lands stops the
 * first few days of verdicts from over-counting their evidence.
 *
 * Standalone: it never boots Nest, which is why it may read `process.env`
 * directly. Run with `pnpm --filter server exec tsx
 * src/tools/backfill-headline-fingerprints.ts`.
 */

/** Rows per round trip. Large enough to be quick, small enough to stay cheap. */
const BATCH_SIZE = 500;

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');

  const pool = new Pool({ connectionString });
  let updated = 0;

  try {
    for (;;) {
      const { rows } = await pool.query<{ id: string; headline: string }>(
        `SELECT id, headline FROM news
         WHERE headline_fingerprint IS NULL
         LIMIT $1`,
        [BATCH_SIZE],
      );
      if (rows.length === 0) break;

      // One statement per batch rather than per row: the fingerprint is
      // computed here, so the round trip is the only cost worth minimising.
      await pool.query(
        `UPDATE news AS n
         SET headline_fingerprint = v.fingerprint
         FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::text[]) AS fingerprint) AS v
         WHERE n.id = v.id`,
        [
          rows.map((row) => row.id),
          rows.map((row) => headlineFingerprint(row.headline)),
        ],
      );

      updated += rows.length;
      console.log(`Backfilled ${updated} rows`);
    }
  } finally {
    await pool.end();
  }

  console.log(`Done. ${updated} row(s) fingerprinted.`);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
