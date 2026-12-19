import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { parseLegacyComponent, parseTripleBodyComponent } from '../src/api/triples/triple-rdf-term';
import { TripleComponentDto } from '../src/api/triples/triples.contracts';
import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { buildRdfTerm } from '../src/domain/rdf/rdf-term-renderer';
import { normalizeRdfDatatype } from '../src/domain/rdf/rdf-datatype-registry';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import {
  getOneDbValueMappingByDataTypeId,
  ONE_DB_VALUE_MAPPINGS,
  resolveOneDbWriteMapping,
} from '../src/infrastructure/onedb-values/one-db-value.mapping';
import type { ValueStorageInput } from '../src/infrastructure/onedb-values/one-db-value.types';
import { plannedReadValue } from '../src/infrastructure/onedb-values/value-read.service';
import { inferRdfSemanticsFromStoredValue } from '../src/infrastructure/onedb-values/stored-value-semantics';
import { literalStorageInput, storedTerm } from '../src/validation/shacl/core-dataset';
import { configureTestAuthEnv } from './auth/test-client.helper';

// Acceptance criterion 1 of #140: a datatype is added by one row of the registry and its storage
// entry. These mocks add both for `xsd:gYear`, which HD does not take, and nothing else; parsing in
// every input style, the storage mapping, the read side and the OpenAPI enums follow from them.
const GYEAR = 'http://www.w3.org/2001/XMLSchema#gYear';

vi.mock('../src/domain/datatypes/literal-datatypes', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../src/domain/datatypes/literal-datatypes')>();
  const { InvalidValueError } = await vi.importActual<
    typeof import('../src/domain/invalid-value.error')
  >('../src/domain/invalid-value.error');
  const gYear = {
    prefixed: 'xsd:gYear',
    iri: 'http://www.w3.org/2001/XMLSchema#gYear',
    legacyNames: ['gYear'],
    storedAs: 'gYear',
    parse(lexicalForm: string, field: string): number {
      if (!/^\d{4}$/.test(lexicalForm)) {
        throw new InvalidValueError(`${field} must be a year of four digits`);
      }
      return Number(lexicalForm);
    },
    parseJson(value: number | boolean, field: string): number {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new InvalidValueError(`${field} must be a whole year`);
      }
      return value;
    },
    canonical: String,
  };
  return { ...original, LITERAL_DATATYPES: [...original.LITERAL_DATATYPES, gYear] };
});

vi.mock('../src/infrastructure/onedb-values/one-db-value.tables', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../src/infrastructure/onedb-values/one-db-value.tables')>();
  return {
    ...original,
    LITERAL_TABLES: {
      ...original.LITERAL_TABLES,
      'xsd:gYear': {
        dataTypeId: 17,
        dataType: 'dtGYear',
        tableName: 'dtGYear',
        columnType: 'integer',
      },
    },
  };
});

const parsedYear = { type: 'gYear', value: 2026, rdfTermType: 'literal', rdfDatatype: 'xsd:gYear' };

describe('a datatype added by one row of the registry and its storage entry (#140)', () => {
  it.each<[string, Parameters<typeof parseTripleBodyComponent>[0]]>([
    ['the legacy style', { type: 'gYear' as never, value: '2026' }],
    ['the legacy style with a JSON number', { type: 'gYear' as never, value: 2026 }],
    ['the term style', { term: '"2026"^^xsd:gYear' }],
    ['the term style with the IRI', { term: `"2026"^^<${GYEAR}>` }],
    ['the structured style', { termType: 'literal', value: '2026', datatype: 'xsd:gYear' }],
    [
      'the structured style with the IRI',
      { termType: 'literal', value: '2026', datatype: `<${GYEAR}>` },
    ],
  ])('is parsed by its row in %s', (_, component) => {
    expect(parseTripleBodyComponent(component, 'object')).toEqual(parsedYear);
  });

  it.each<[string, Parameters<typeof parseTripleBodyComponent>[0], string]>([
    ['the legacy style', { type: 'gYear' as never, value: '26' }, 'object'],
    ['the term style', { term: '"26"^^xsd:gYear' }, 'object.value'],
    [
      'the structured style',
      { termType: 'literal', value: '26', datatype: 'xsd:gYear' },
      'object.value',
    ],
  ])('is refused by its row in %s', (_, component, field) => {
    expect(() => parseTripleBodyComponent(component, 'object')).toThrow(
      `${field} must be a year of four digits`,
    );
  });

  it('is a type of the legacy DTO and of the query filter, and a datatype of the term styles', async () => {
    expect(
      await validate(plainToInstance(TripleComponentDto, { type: 'gYear', value: '2026' })),
    ).toEqual([]);
    expect(parseLegacyComponent('gYear' as never, '2026', 'objectValue')).toEqual(parsedYear);
    expect(normalizeRdfDatatype(`<${GYEAR}>`)).toBe('xsd:gYear');
  });

  it('is stored in its table, and reads back as a literal of its datatype', () => {
    const input = { type: 'gYear', value: 2026 } as unknown as ValueStorageInput;
    const write = resolveOneDbWriteMapping(input);
    expect(write).toEqual({
      mapping: { dataTypeId: 17, dataType: 'dtGYear', tableName: 'dtGYear', columnType: 'integer' },
      rawValue: 2026,
    });
    expect(ONE_DB_VALUE_MAPPINGS.at(-1)).toBe(write.mapping);
    expect(getOneDbValueMappingByDataTypeId(17)).toBe(write.mapping);

    const read = plannedReadValue(write);
    expect(read).toEqual({
      valueListId: 'planned',
      dataTypeId: 17,
      dataType: 'dtGYear',
      rawValue: 2026,
    });
    expect(inferRdfSemanticsFromStoredValue(read)).toEqual({
      rdfTermType: 'literal',
      rdfDatatype: 'xsd:gYear',
    });
    expect(buildRdfTerm(2026, 'literal', 'xsd:gYear')).toBe('"2026"^^xsd:gYear');
    // The validator's term of the stored value, and its lookup of that term.
    expect(storedTerm(read)).toEqual({ type: 'literal', value: '2026', datatype: GYEAR });
    expect(literalStorageInput({ type: 'literal', value: '2026', datatype: GYEAR })).toEqual(input);
  });

  describe('in the OpenAPI document', () => {
    let app: NestFastifyApplication;
    let schemas: Record<string, { properties: Record<string, { enum?: string[] }> }>;
    let parameters: { name: string; schema?: { enum?: string[] } }[];

    beforeAll(async () => {
      process.env.DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
      process.env.DB_NAME = process.env.DB_NAME ?? 'onedb';
      process.env.DB_USER = process.env.DB_USER ?? 'onedb';
      configureTestAuthEnv();
      const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] })
        .overrideProvider(DatabaseService)
        .useValue({ ping: async () => ({ status: 'ok', latencyMs: 0 }) })
        .compile();
      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      configureHttpApp(app);
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      const document = (await app.inject({ method: 'GET', url: '/docs/openapi.json' })).json();
      schemas = document.components.schemas;
      parameters = document.paths['/triples'].get.parameters;
    });
    afterAll(async () => {
      await app?.close();
    });

    it('is in the enums of the legacy type, of the datatypes and of the tables', () => {
      for (const dto of ['TripleComponentDto', 'ShapeAllowedValueDto'])
        expect(schemas[dto]!.properties.type!.enum!.slice(-4), dto).toEqual([
          'hexBinary',
          'gYear',
          'string',
          'uri',
        ]);
      expect(
        parameters.find((parameter) => parameter.name === 'objectType')!.schema!.enum,
      ).toContain('gYear');
      for (const dto of ['ShapePropertyDefinitionDto', 'ResolvedShapePropertyDefinitionDto'])
        expect(schemas[dto]!.properties.datatype!.enum!.slice(-3), dto).toEqual([
          'xsd:hexBinary',
          'xsd:gYear',
          'rdf:langString',
        ]);
      expect(schemas.TripleValueResponseDto!.properties.dataType!.enum!.slice(-2)).toEqual([
        'dtLangString',
        'dtGYear',
      ]);
    });
  });
});
