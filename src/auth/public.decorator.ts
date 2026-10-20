import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'healthydata:auth:public';

/** A route that needs no credentials: `/health` (the OpenAPI routes are outside Nest's guards). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);
