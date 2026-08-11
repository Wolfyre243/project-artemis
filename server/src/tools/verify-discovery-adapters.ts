import 'dotenv/config';

/**
 * Smoke-tests the discovery providers against the live APIs.
 *
 * Endpoint shapes are the part of an adapter that cannot be verified by the
 * type system or by a unit test — FMP in particular moves paths between its
 * legacy and `stable` API lines depending on plan vintage. Running this before
 * trusting a scan turns "no candidates today" into an answerable question.
 *
 * Standalone: it never boots Nest, which is why it may read `process.env`
 * directly. Run with `pnpm --filter server exec tsx
 * src/tools/verify-discovery-adapters.ts`.
 */

const ALPACA_BASE =
  process.env.ALPACA_DATA_BASE_URL?.trim() || 'https://data.alpaca.markets';
const FMP_BASE = 'https://financialmodelingprep.com/stable';

const alpacaHeaders = {
  'APCA-API-KEY-ID': process.env.ALPACA_API_KEY ?? '',
  'APCA-API-SECRET-KEY': process.env.ALPACA_SECRET_KEY ?? '',
};

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

async function check(
  name: string,
  run: () => Promise<string>,
): Promise<CheckResult> {
  try {
    return { name, ok: true, detail: await run() };
  } catch (error) {
    return { name, ok: false, detail: (error as Error).message };
  }
}

async function getJson(
  url: string,
  headers?: Record<string, string>,
): Promise<unknown> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status}: ${(await response.text()).slice(0, 160)}`,
    );
  }
  return response.json();
}

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

async function main(): Promise<void> {
  const results: CheckResult[] = [];

  if (!process.env.ALPACA_API_KEY || !process.env.ALPACA_SECRET_KEY) {
    results.push({
      name: 'alpaca',
      ok: false,
      detail: 'ALPACA_API_KEY / ALPACA_SECRET_KEY not set',
    });
  } else {
    results.push(
      await check('alpaca movers', async () => {
        const payload = (await getJson(
          `${ALPACA_BASE}/v1beta1/screener/stocks/movers?top=10`,
          alpacaHeaders,
        )) as { gainers?: unknown; losers?: unknown };
        return `${count(payload.gainers)} gainers, ${count(payload.losers)} losers`;
      }),
      await check('alpaca most-actives', async () => {
        const payload = (await getJson(
          `${ALPACA_BASE}/v1beta1/screener/stocks/most-actives?by=volume&top=10`,
          alpacaHeaders,
        )) as { most_actives?: unknown };
        return `${count(payload.most_actives)} symbols`;
      }),
      await check('alpaca snapshots (bulk)', async () => {
        const payload = (await getJson(
          `${ALPACA_BASE}/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA`,
          alpacaHeaders,
        )) as Record<string, unknown>;
        return `${Object.keys(payload).length} of 3 symbols returned`;
      }),
      await check('alpaca bars (bulk)', async () => {
        const payload = (await getJson(
          `${ALPACA_BASE}/v2/stocks/bars?symbols=AAPL,MSFT&timeframe=1Min&limit=20&sort=asc`,
          alpacaHeaders,
        )) as { bars?: Record<string, unknown[]> };
        const bars = payload.bars ?? {};
        const total = Object.values(bars).reduce(
          (sum, list) => sum + count(list),
          0,
        );
        return `${Object.keys(bars).length} symbols, ${total} bars`;
      }),
    );
  }

  if (!process.env.FMP_API_KEY) {
    results.push({
      name: 'fmp',
      ok: false,
      detail: 'FMP_API_KEY not set',
    });
  } else {
    const key = process.env.FMP_API_KEY;
    const today = new Date().toISOString().slice(0, 10);

    results.push(
      await check('fmp sector-performance-snapshot', async () => {
        const payload = (await getJson(
          `${FMP_BASE}/sector-performance-snapshot?date=${today}&apikey=${key}`,
        )) as { sector?: string; averageChange?: number }[];
        if (!Array.isArray(payload) || payload.length === 0) {
          // Empty is normal before the first close of a new session; the
          // adapter falls back to the previous snapshot.
          return 'no rows yet for today (expected before the close)';
        }
        const sectors = new Set(payload.map((row) => row.sector));
        return `${sectors.size} sectors across ${payload.length} rows`;
      }),
      await check('fmp movers', async () => {
        const [gainers, losers] = await Promise.all([
          getJson(`${FMP_BASE}/biggest-gainers?apikey=${key}`),
          getJson(`${FMP_BASE}/biggest-losers?apikey=${key}`),
        ]);
        return `${count(gainers)} gainers, ${count(losers)} losers`;
      }),
      await check('fmp most-actives', async () => {
        const payload = await getJson(`${FMP_BASE}/most-actives?apikey=${key}`);
        return `${count(payload)} symbols`;
      }),
      await check('fmp profile', async () => {
        const payload = await getJson(
          `${FMP_BASE}/profile?symbol=AAPL&apikey=${key}`,
        );
        const first = Array.isArray(payload)
          ? (payload[0] as { sector?: string; industry?: string } | undefined)
          : undefined;
        return `sector ${first?.sector ?? 'n/a'}, industry ${first?.industry ?? 'n/a'}`;
      }),
    );
  }

  for (const result of results) {
    console.log(`${result.ok ? '✅' : '❌'} ${result.name}: ${result.detail}`);
  }

  const failed = results.filter((result) => !result.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed.`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('Verification failed:', error);
  process.exit(1);
});
