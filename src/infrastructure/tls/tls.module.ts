import { Global, Module } from '@nestjs/common';

import { DatabaseModule } from '../db/database.module';
import { TlsContextService } from './tls-context.service';

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [TlsContextService],
  exports: [TlsContextService],
})
export class TlsModule {}
