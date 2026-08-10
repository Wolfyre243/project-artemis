// import { Injectable, OnModuleDestroy } from '@nestjs/common';
// import { Redis } from 'ioredis';
// import { RedisConfigProvider } from '../config/redis.config.js';

// @Injectable()
// export class RedisService implements OnModuleDestroy {
//   private readonly client: Redis;

//   constructor(config: RedisConfigProvider) {
//     this.client = new Redis(config.connectionString, {
//       maxRetriesPerRequest: null,
//       enableReadyCheck: false,
//     });
//   }

//   getClient(): Redis {
//     return this.client;
//   }

//   async onModuleDestroy(): Promise<void> {
//     await this.client.quit();
//   }
// }
