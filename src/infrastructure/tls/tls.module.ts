import { Global, Module } from '@nestjs/common';

import { TlsContextService } from './tls-context.service';

@Global()
@Module({
  providers: [TlsContextService],
  exports: [TlsContextService],
})
export class TlsModule {}
