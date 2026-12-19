import { type DynamicModule, Global, Module } from '@nestjs/common';

import { APP_CONFIG } from './config.constants';
import { type AppConfig, parseEnv } from './env.schema';

/**
 * HD's configuration, for every module (`@Inject(APP_CONFIG)`). `forRoot` takes a configuration
 * that is parsed already, as `src/main.ts` parses it once for the HTTP adapter; without one, the
 * module parses `process.env`, as the test suites that build the application need.
 */
@Global()
@Module({})
export class ConfigModule {
  static forRoot(config?: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [
        config
          ? { provide: APP_CONFIG, useValue: config }
          : { provide: APP_CONFIG, useFactory: () => parseEnv(process.env) },
      ],
      exports: [APP_CONFIG],
    };
  }
}
