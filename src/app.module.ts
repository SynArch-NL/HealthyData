import { type DynamicModule, Module } from '@nestjs/common';

import { HealthModule } from './api/health/health.module';
import { TriplesModule } from './api/triples/triples.module';
import { ValidationApiModule } from './api/validation/validation.module';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import type { AppConfig } from './config/env.schema';
import { TlsModule } from './infrastructure/tls/tls.module';

/**
 * HD's application: `AppModule.forRoot(config)` with a parsed configuration, or
 * `AppModule.forRoot()` to parse `process.env`.
 */
@Module({})
export class AppModule {
  static forRoot(config?: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        AuthModule,
        TlsModule,
        HealthModule,
        TriplesModule,
        ValidationApiModule,
      ],
    };
  }
}
