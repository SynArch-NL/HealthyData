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
import { parseEnv } from '../../src/validation/env.schema';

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
    [literal('7', XSD + 'short'), { type: 'short', value: '7' }],
    [literal('true', XSD + 'boolean'), { type: 'boolean', value: true }],
    [literal('false', XSD + 'boolean'), { type: 'boolean', value: false }],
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

  it.each([
    literal('x', XSD + 'int'),
    literal('yes', XSD + 'boolean'),
    literal('1.5', XSD + 'integer'),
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
    // The first write learns the shapes from a full validation.
    expect(
      (await service.assertWritten(executor, { deleted: [], insertedIds: [valid.id], since: '0' }))
        .valid,
    ).toBe(true);
    stored.push(invalid);
    await expect(
      service.assertWritten(executor, { deleted: [], insertedIds: [invalid.id], since: '0' }),
    ).rejects.toMatchObject({ response: { message: 'SHACL validation failed' } });
    expect(datasets.read).toHaveBeenCalledTimes(2);
  });

  it('validates a planned change in full', async () => {
    const { service, datasets } = setup([...shape, valid]);
    const executor = {} as QueryExecutor;
    expect(
      (await service.assertWritten(executor, { deleted: [], insertedIds: [valid.id], since: '0' }))
        .valid,
    ).toBe(true);
    expect(
      await service.validatePlanned(executor, { deleted: [], inserted: [invalid] }),
    ).toMatchObject({
      valid: false,
      errors: [expect.objectContaining({ code: 'PatternViolation' })],
    });
    expect(datasets.read).toHaveBeenCalledTimes(2);
  });
});
