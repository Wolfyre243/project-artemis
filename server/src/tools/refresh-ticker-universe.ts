import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

/**
 * Regenerates the ticker universe used by the news symbol extractor.
 *
 * Run with `pnpm --filter server universe:refresh`. The output is data, not
 * source, so it is gitignored — every checkout regenerates it, and a stale file
 * only costs recall on newly listed symbols.
 */
const finnhubSymbolSchema = z.object({
  symbol: z.string(),
  description: z.string().default(''),
  displaySymbol: z.string().optional(),
  type: z.string().optional(),
  mic: z.string().optional(),
});

/** Ordinary listed equities; drops warrants, units, rights and the like. */
const KEPT_TYPES = new Set(['Common Stock', 'ADR', 'REIT', 'ETP']);

async function main(): Promise<void> {
  const token = process.env.FINNHUB_API_KEY;
  if (!token) throw new Error('FINNHUB_API_KEY is not set');

  // A blank TICKER_UNIVERSE_PATH means "not configured", same as an absent one.
  const outputPath =
    process.env.TICKER_UNIVERSE_PATH?.trim() || './data/ticker-universe.json';

  const response = await fetch(
    `https://finnhub.io/api/v1/stock/symbol?exchange=US&token=${token}`,
  );
  if (!response.ok) {
    throw new Error(`Finnhub returned HTTP ${response.status}`);
  }

  const raw = z.array(finnhubSymbolSchema).parse(await response.json());

  const universe = raw
    .filter((entry) => !entry.type || KEPT_TYPES.has(entry.type))
    // Symbols longer than the ticker column, and dotted class shares, are more
    // trouble than they are worth in free-text matching.
    .filter((entry) => entry.symbol.length <= 10 && !entry.symbol.includes('.'))
    .map((entry) => ({
      symbol: entry.symbol.toUpperCase(),
      name: entry.description,
      exchange: entry.mic,
    }));

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(universe, null, 0), 'utf8');

  console.log(`Wrote ${universe.length} symbols to ${outputPath}`);
}

main().catch((error: unknown) => {
  console.error('Ticker universe refresh failed:', error);
  process.exit(1);
});
