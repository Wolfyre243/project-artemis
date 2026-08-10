import { AppConfigModule } from '@/config/config.module';
import { DatabaseConfigProvider } from '@/config/database.config';
import { Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { relations } from './relations';

export const DATABASE_CLIENT_TOKEN = 'DATABASE_CLIENT';

const createDatabaseClient = (dbConfig: DatabaseConfigProvider) =>
  drizzle({
    connection: dbConfig.connectionString,
    relations,
  });

export type DatabaseClient = ReturnType<typeof createDatabaseClient>;

@Module({
  imports: [AppConfigModule],
  providers: [
    {
      provide: DATABASE_CLIENT_TOKEN,
      inject: [DatabaseConfigProvider],
      useFactory: createDatabaseClient,
    },
  ],
  exports: [DATABASE_CLIENT_TOKEN],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.db.$client.end();
  }
}
