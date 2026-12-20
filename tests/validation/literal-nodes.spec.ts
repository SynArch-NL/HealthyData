import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DatabaseService, QueryExecutor } from '../../src/infrastructure/db/database.service';
import {
  literalStorageInput,
  type CoreDatasetRepository,
  type CoreTerm,
  type CoreTriple,
} from '../../src/validation/shacl/core-dataset';
import { UnreadableNode } from '../../src/validation/shacl/core-incremental';
import { CoreValidationService } from '../../src/validation/shacl/core-validation.service';
import { parseEnv } from '../../src/config/env.schema';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const SH = 'http://www.w3.org/ns/shacl#';
const EX = 'https://literal-nodes.test/';
const literal = (value: string, datatype?: string, language?: string): CoreTerm => ({
  type: 'literal',
  value,
  ...(datatype ? { datatype } : {}),
  ...(language ? { language } : {}),
});

describe('literalStorageInput', () => {
  it.each([
    [literal('1.5', XSD + 'decimal'), { type: 'decimal', value: '1.5' }],
    // The value of the parse of the datatype (#140), as the API gives it to the storage mapping.
    [literal('7', XSD + 'short'), { type: 'short', value: 7 }],
    [literal('true', XSD + 'boolean'), { type: 'boolean', value: true }],
    [literal('false', XSD + 'boolean'), { type: 'boolean', value: false }],
    [literal('1', XSD + 'boolean'), { type: 'boolean', value: true }],
    [literal('1.5', XSD + 'float'), { type: 'float', value: 1.5 }],
    [
      literal('2026-04-15T13:45:00.000Z', XSD + 'dateTime'),
      { type: 'dateTime', value: '2026-04-15T13:45:00.000Z' },
    ],
    [literal('0AFF', XSD + 'hexBinary'), { type: 'hexBinary', value: '0AFF' }],
    [literal('text', XSD + 'string'), { type: 'string', value: 'text' }],
    [literal('text'), { type: 'string', value: 'text' }],
    [
      literal(EX + 'o', XSD + 'anyURI'),
      { type: 'typedLiteral', value: EX + 'o', datatype: XSD + 'anyURI' },
    ],
    [
      literal('tekst', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString', 'nl'),
      { type: 'langString', value: 'tekst', language: 'nl' },
    ],
  ] as const)('gives the storage input of %j', (term, input) => {
    expect(literalStorageInput(term)).toEqual(input);
  });

  // A stored value can read back in a form that the parse refuses: a float that an earlier version
  // stored as infinity, a dateTime after the year 9999.
  it.each([
    literal('x', XSD + 'int'),
    literal('yes', XSD + 'boolean'),
    literal('TRUE', XSD + 'boolean'),
    literal('1.5', XSD + 'integer'),
    literal('INF', XSD + 'float'),
    literal('-INF', XSD + 'double'),
    literal('0x1F', XSD + 'double'),
    literal('10000-01-01T00:00:00.000Z', XSD + 'dateTime'),
    literal('tekst', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString', 'not a tag'),
    literal('x', 'not an IRI'),
  ])('has no stored form for %j', (term) => {
    expect(() => literalStorageInput(term)).toThrow(UnreadableNode);
  });
});

describe('incremental validation with a node that cannot be looked up', () => {
  const services: CoreValidationService[] = [];
  afterEach(async () => {
    for (const service of services.splice(0)) await service.onModuleDestroy();
  });

  const iri = (value: string): CoreTerm => ({ type: 'iri', value });
  const t = (id: string, subject: string, predicate: string, object: CoreTerm): CoreTriple => ({
    id,
    subject: iri(subject),
    predicate: iri(predicate),
    object,
  });
  const shape = [
    t('1', EX + 'S', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', iri(SH + 'NodeShape')),
    t('2', EX + 'S', SH + 'targetObjectsOf', iri(EX + 'email')),
    t('3', EX + 'S', SH + 'pattern', literal('@', XSD + 'string')),
  ];
  const valid = t('4', EX + 'a', EX + 'email', literal('a@example.org', XSD + 'string'));
  const invalid = t('5', EX + 'b', EX + 'email', literal('not-an-address', XSD + 'string'));

  /** A service whose reader cannot look up any node, over the given stored triples. */
  function setup(stored: CoreTriple[]) {
    const unreadable = async (): Promise<CoreTriple[]> => {
      throw new UnreadableNode('no stored form');
    };
    const datasets = {
      shapeFingerprint: async () => '3:3',
      count: async () => stored.length,
      read: vi.fn(async () => stored),
      readByIds: async (_executor: unknown, ids: readonly string[]) =>
        stored.filter((t) => ids.includes(t.id)),
      reader: () => ({ triplesOfSubjects: unreadable, triplesWithObjects: unreadable }),
    };
    const config = parseEnv({
      DB_HOST: 'test',
      DB_NAME: 'test',
      DB_USER: 'test',
      DB_SSL_MODE: 'disable',
      NODE_ENV: 'test',
      TLS_MODE: 'off',
      AUTH_DISABLED: 'true',
      SHACL_INCREMENTAL_VALIDATION: 'true',
    });
    const service = new CoreValidationService(
      datasets as unknown as CoreDatasetRepository,
      {} as DatabaseService,
      config,
    );
    services.push(service);
    return { service, datasets };
  }

  it('validates a written change in full', async () => {
    const stored = [...shape, valid];
    const { service, datasets } = setup(stored);
    const executor = {} as QueryExecutor;
    // A dry run learns the shapes from a full validation; a write would keep them only once it had
    // committed in a transaction of the service's (#145).
    expect((await service.validatePlanned(executor, { deleted: [], inserted: [] })).valid).toBe(
      true,
    );
    expect(await service.storedShapes()).toEqual({ validation: 'incremental' });
    stored.push(invalid);
    await expect(
      service.assertWritten(executor, { deleted: [], insertedIds: [invalid.id], since: '0' }),
    ).rejects.toMatchObject({ response: { message: 'SHACL validation failed' } });
    expect(datasets.read).toHaveBeenCalledTimes(2);
  });

  it('validates a planned change in full', async () => {
    const { service, datasets } = setup([...shape, valid]);
    const executor = {} as QueryExecutor;
    expect((await service.validatePlanned(executor, { deleted: [], inserted: [] })).valid).toBe(
      true,
    );
    expect(await service.storedShapes()).toEqual({ validation: 'incremental' });
    expect(
      await service.validatePlanned(executor, { deleted: [], inserted: [invalid] }),
    ).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: 'PatternViolation' })],
    });
    expect(datasets.read).toHaveBeenCalledTimes(2);
  });
});
