import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';

import { DatabaseModule } from '../infrastructure/db/database.module';
import { AuditInterceptor } from './audit.interceptor';
import { ClientAuthGuard } from './client-auth.guard';
import { RequestContextInterceptor } from './request-context';

/** Client authentication and scopes for every route (ADR 0001); see docs/api/api-layer.md. */
@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: APP_GUARD, useClass: ClientAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AuthModule {}
