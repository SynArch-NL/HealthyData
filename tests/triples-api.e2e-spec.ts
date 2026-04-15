import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { getOneDbValueMappingByDataTypeId } from '../src/infrastructure/onedb-values/one-db-value.mapping';
import { normalizeOneDbDataTypeId, normalizeOneDbId } from '../src/infrastructure/onedb-values/one-db-value.db.util';
import {
  configureOneDbTestEnv,
  ensureOneDbTestSchema,
  resetOneDbTestData,
} from './onedb-test-db';

describe('Triples API', () => {
  let app: NestFastifyApplication;
  let databaseService: DatabaseService;
  const createdTripleIds: string[] = [];
  const createdValueListIds: string[] = [];

  beforeAll(async () => {
    configureOneDbTestEnv();

    const testingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = testingModule.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureHttpApp(app, { enableSwagger: false });

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    databaseService = testingModule.get(DatabaseService);

    await ensureOneDbTestSchema(databaseService);
    await resetOneDbTestData(databaseService);
  });

  afterEach(async () => {
    while (createdTripleIds.length > 0) {
      const tripleId = createdTripleIds.pop();

      if (tripleId) {
        await databaseService.query('DELETE FROM "Triples" WHERE "id" = $1', [tripleId]);
      }
    }

    while (createdValueListIds.length > 0) {
      const valueListId = createdValueListIds.pop();

      if (!valueListId) {
        continue;
      }

      const valueListRow = await databaseService.query<{
        dataTypeId: string | number | bigint;
        valueId: string | number | bigint;
      }>('SELECT "dataTypeId", "valueId" FROM "valueList" WHERE "id" = $1', [valueListId]);
      const row = valueListRow.rows[0];

      if (!row) {
        continue;
      }

      const dataTypeId = normalizeOneDbDataTypeId(row.dataTypeId, 'valueList.dataTypeId');
      const valueId = normalizeOneDbId(row.valueId, 'valueList.valueId');
      const mapping = getOneDbValueMappingByDataTypeId(dataTypeId);

      await databaseService.transaction(async (executor) => {
        await executor.query('DELETE FROM "valueList" WHERE "id" = $1', [valueListId]);

        if (mapping) {
          await executor.query(`DELETE FROM "${mapping.tableName}" WHERE "id" = $1`, [valueId]);
        }
      });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates and reads triples through generic /triples endpoints', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/55',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: true,
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    const readResponse = await app.inject({
      method: 'GET',
      url: `/triples/${createdTriple.tripleId}`,
    });

    expect(readResponse.statusCode).toBe(200);
    expect(readResponse.json()).toEqual(createdTriple);
  });

  it('supports semantically neutral query filters without /specification or /mapping routes', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Observation/77',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasStatus',
        },
        object: {
          type: 'string',
          value: 'final',
        },
      },
    });

    const createdTriple = createResponse.json();
    createdTripleIds.push(createdTriple.tripleId);
    createdValueListIds.push(
      createdTriple.subjectValueListId,
      createdTriple.predicateValueListId,
      createdTriple.objectValueListId,
    );

    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
        subjectValue: 'https://example.org/Observation/77',
        predicateType: 'uri',
        predicateValue: 'https://example.org/hasStatus',
        objectType: 'string',
        objectValue: 'final',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [createdTriple],
      limit: 50,
      offset: 0,
    });
  });

  it('rejects incomplete semantic query filters', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/triples',
      query: {
        subjectType: 'uri',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      message: 'subjectType and subjectValue must be provided together for semantic filtering',
      path: '/triples?subjectType=uri',
      method: 'GET',
    });
  });

  it('rejects invalid body values for the generic DTO contract', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'not-a-valid-uri',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/hasValue',
        },
        object: {
          type: 'string',
          value: 'ok',
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      statusCode: 400,
      path: '/triples',
      method: 'POST',
    });
  });

  it('reuses existing RDF-terms and the existing triple on repeated POST /triples', async () => {
    const firstResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/reuse-api',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: false,
        },
      },
    });
    const secondResponse = await app.inject({
      method: 'POST',
      url: '/triples',
      payload: {
        subject: {
          type: 'uri',
          value: 'https://example.org/Patient/reuse-api',
        },
        predicate: {
          type: 'uri',
          value: 'https://example.org/openEHR/value',
        },
        object: {
          type: 'boolean',
          value: false,
        },
      },
    });

    expect(firstResponse.statusCode).toBe(201);
    expect(secondResponse.statusCode).toBe(201);

    const firstTriple = firstResponse.json();
    const secondTriple = secondResponse.json();

    createdTripleIds.push(firstTriple.tripleId, secondTriple.tripleId);
    createdValueListIds.push(
      firstTriple.subjectValueListId,
      firstTriple.predicateValueListId,
      firstTriple.objectValueListId,
      secondTriple.subjectValueListId,
      secondTriple.predicateValueListId,
      secondTriple.objectValueListId,
    );

    expect(secondTriple).toEqual(firstTriple);
  });
});
