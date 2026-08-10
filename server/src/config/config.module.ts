import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envSchema } from './env.schema';
import { DatabaseConfigProvider } from './database.config';
import { RedisConfigProvider } from './redis.config';
import { SystemConfigProvider } from './system.config';
import { TelegramConfigProvider } from './telegram.config';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
      validate: (raw) => envSchema.parse(raw),
    }),
  ],
  exports: [
    DatabaseConfigProvider,
    RedisConfigProvider,
    TelegramConfigProvider,
    SystemConfigProvider,
  ],
})
export class AppConfigModule {}
