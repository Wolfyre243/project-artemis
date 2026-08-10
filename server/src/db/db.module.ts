import { AppConfigModule } from '@/config/config.module';
import { DatabaseConfigProvider } from '@/config/database.config';
import { Module } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';
import { relations } from './relations';

export const DATABASE_CLIENT_TOKEN = 'DATABASE_CLIENT';

@Module({
  imports: [AppConfigModule],
  providers: [
    {
      provide: DATABASE_CLIENT_TOKEN,
      inject: [DatabaseConfigProvider],
      useFactory: async (dbConfig: DatabaseConfigProvider) => {
        return drizzle({
          connection: dbConfig.connectionString,
          relations,
        });
      },
    },
  ],
  exports: [DATABASE_CLIENT_TOKEN]
})
export class DatabaseModule {}
