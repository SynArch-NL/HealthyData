import { type ArgumentMetadata, BadRequestException, type PipeTransform } from '@nestjs/common';

import { databaseIdMessage, isDatabaseId } from '../validation/database-id.validator';

/**
 * An id in the path of a route: anything that is not a positive database id answers 400 with the
 * name of the parameter, before the handler, not a SQLSTATE 22P02 or 22003 from the database (#67).
 * The ids of a query or a body have `@IsDatabaseId()`.
 */
export class DatabaseIdPipe implements PipeTransform<unknown, string> {
  transform(value: unknown, { data }: ArgumentMetadata): string {
    if (!isDatabaseId(value)) throw new BadRequestException(databaseIdMessage(data ?? 'id'));
    return value;
  }
}
