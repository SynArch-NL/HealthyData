import { Global, Module } from '@nestjs/common';

import { parseEnv } from '../../validation/env.schema';
import { APP_CONFIG } from './database.constants';
import { DatabaseService } from './database.service';

@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => parseEnv(process.env),
    },
    DatabaseService,
  ],
  exports: [APP_CONFIG, DatabaseService],
})
export class DatabaseModule {}

