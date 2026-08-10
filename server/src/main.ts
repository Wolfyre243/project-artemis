import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { SystemConfigProvider } from './config/system.config';
import { TelegramConfigProvider } from './config/telegram.config';
import { MarketDataConfigProvider } from './config/market-data.config';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // Required for onModuleDestroy hooks (Redis quit, pg pool end) to run on SIGTERM/SIGINT.
  app.enableShutdownHooks();
  // Retrieve .env port variable
  const systemConfig = app.get(SystemConfigProvider);
  const telegramConfig = app.get(TelegramConfigProvider);
  const marketDataConfig = app.get(MarketDataConfigProvider);

  console.clear();
  console.log(`
    ░███    ░█████████  ░██████████░██████████ ░███     ░███ ░██████  ░██████
    ░██░██   ░██     ░██     ░██    ░██         ░████   ░████   ░██   ░██   ░██
  ░██  ░██  ░██     ░██     ░██    ░██         ░██░██ ░██░██   ░██  ░██
  ░█████████ ░█████████      ░██    ░█████████  ░██ ░████ ░██   ░██   ░████████
  ░██    ░██ ░██   ░██       ░██    ░██         ░██  ░██  ░██   ░██          ░██
  ░██    ░██ ░██    ░██      ░██    ░██         ░██       ░██   ░██   ░██   ░██
  ░██    ░██ ░██     ░██     ░██    ░██████████ ░██       ░██ ░██████  ░██████
  \n
  `);
  console.log(`Listening on port ${systemConfig.port}`);
  console.log(
    `Telegram notifications: ${telegramConfig.enabled ? `enabled (channel: ${telegramConfig.channelId})` : 'DISABLED (check TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID)'}`,
  );
  console.log(
    `Enabled market-data adapters: ${
      [
        marketDataConfig.finnhubApiKey && 'finnhub',
        marketDataConfig.twelvedataApiKey && 'twelvedata',
        marketDataConfig.fmpApiKey && 'fmp',
        marketDataConfig.alpacaApiKey &&
          marketDataConfig.alpacaSecretKey &&
          'alpaca',
      ]
        .filter(Boolean)
        .join(', ') || 'none'
    }`,
  );
  console.log(`Watchlist: ${systemConfig.watchlist.join(', ') || '(empty)'}`);

  await app.listen(systemConfig.port);
}
void bootstrap();
