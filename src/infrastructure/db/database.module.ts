import { Global, Module } from '@nestjs/common';

import { DatabaseService } from './database.service';

/** The connection pool to PostgreSQL. Its configuration comes from the global `ConfigModule`. */
@Global()
@Module({
  providers: [DatabaseService],
  exports: [DatabaseService],
})
export class DatabaseModule {}
