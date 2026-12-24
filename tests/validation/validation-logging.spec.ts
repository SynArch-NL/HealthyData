import type { ChildProcess } from 'node:child_process';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runAsSystem } from '../../src/common/request-context';
import type { TripleCreateInput, TripleValueInput } from '../../src/domain/triples/triple-values';
import { InMemoryOneDb } from '../onedb-triples/in-memory-onedb.helper';

// The validation layer logs each fallback to a full validation, each restart of its worker and each
// timeout (#145); the timeout's line is checked in worker-recovery.spec.ts, with a short time limit. A
// fallback that every write takes gives one line at `log`, the others go to `debug`.

const EX = 'https://validation-logging.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_SUBCLASS_OF = 'http://www.w3.org/2000/01/rdf-schema#subClassOf';

const iri = (value: string): TripleValueInput => ({ type: 'uri', value, rdfTermType: 'iri' });
const t = (subject: string, predicate: string, object: string): TripleCreateInput => ({
  subject: iri(EX + subject),
  predicate: iri(predicate.startsWith('http') ? predicate : EX + predicate),
  object: iri(object.startsWith('http') ? object : EX + object),
});

const stores: InMemoryOneDb[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  vi.restoreAllMocks();
});

/** A store, and the lines of the validation layer at each level. */
function storeWithLog(incremental: boolean) {
  const store = new InMemoryOneDb(incremental);
  stores.push(store);
  const lines = (level: 'log' | 'debug' | 'warn') =>
    vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  const levels = { log: lines('log'), debug: lines('debug'), warn: lines('warn') };
  const write = (triples: TripleCreateInput[]) =>
    runAsSystem(() =>
      store.service.createTripleBatch({
        mode: 'all-or-nothing',
        includeItems: false,
        items: triples.map((input) => ({ input })),
      }),
    );
  /** The lines at a level that begin with `prefix`. */
  const logged = (level: keyof typeof levels, prefix: string) =>
    levels[level].mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith(prefix));
  return { store, write, logged };
}

const FALLBACK = 'SHACL validation of a ';

describe('the log of the validation layer', () => {
  it('logs a fallback to a full validation once per reason, and a repeat at debug', async () => {
    const { write, logged } = storeWithLog(true);
    // Instances of ex:A know only instances of ex:B, along a path without bound.
    await write([
      t('S', RDF_TYPE, SH + 'NodeShape'),
      t('S', SH + 'targetClass', 'A'),
      t('S', SH + 'property', 'P'),
      t('P', SH + 'path', 'knowsPath'),
      t('knowsPath', SH + 'oneOrMorePath', 'knows'),
      t('P', SH + 'class', 'B'),
    ]);
    await write([t('b', RDF_TYPE, 'B')]);
    await write([t('a', RDF_TYPE, 'A'), t('a', 'knows', 'b')]);

    const unbounded =
      'SHACL validation of a write falls back to a full validation: the stored shapes do not validate incrementally: a path of unbounded length';
    expect(logged('log', FALLBACK)).toEqual([
      'SHACL validation of a write falls back to a full validation: the shapes are not known yet',
      unbounded,
    ]);
    expect(logged('debug', FALLBACK)).toEqual([unbounded]);
  });

  // Shapes of eight levels, each with two properties that lead to the next, and data in which every way
  // along the first seven leads to ex:x, from another node: 254 triples, and the walk back from ex:x
  // needs a read for each way. That takes longer than a full validation of this store, so the write is validated in
  // full, and as strictly (#319).
  it('validates a write in full when what it can affect takes longer to read than a full validation', async () => {
    const { write, logged } = storeWithLog(true);
    const levels = [...Array(8).keys()];
    const both = levels.flatMap((level) => [`${level}a`, `${level}b`]);
    await write([
      t('N0', SH + 'targetClass', 'A'),
      ...both.flatMap((name) => {
        const level = Number(name[0]);
        return [
          t(`N${level}`, SH + 'property', `P${name}`),
          t(`P${name}`, SH + 'path', `p${name}`),
          level < 7
            ? t(`P${name}`, SH + 'node', `N${level + 1}`)
            : t(`P${name}`, SH + 'class', 'B'),
        ];
      }),
    ]);
    // The ways to ex:x, by their last letters: the node ex:xab has the property p5a, to ex:xb.
    const ways = (length: number): string[] =>
      length === 0 ? [''] : ways(length - 1).flatMap((way) => [`a${way}`, `b${way}`]);
    await write([
      t('xaaaaaaa', RDF_TYPE, 'A'),
      ...[1, 2, 3, 4, 5, 6, 7]
        .flatMap(ways)
        .map((way) => t(`x${way}`, `p${7 - way.length}${way[0]}`, `x${way.slice(1)}`)),
    ]);
    const costly =
      'SHACL validation of a write falls back to a full validation: what the change can affect takes longer to read than a full validation';
    expect(logged('log', FALLBACK).at(-1)).toBe(costly);
    const invalid = () => write([t('x', 'p7a', 'no B')]);
    await expect(invalid()).rejects.toMatchObject({ status: 400 });
    expect(logged('debug', FALLBACK)).toEqual([costly]);
    // A node that the shapes do not lead along so many ways is validated on its own.
    await write([t('y', RDF_TYPE, 'A'), t('y', 'p0a', 'z')]);
    expect(logged('debug', FALLBACK)).toEqual([costly]);
    // So is the first one in a larger store, whose full validation takes longer than these reads.
    await write(Array.from({ length: 15_000 }, (_, index) => t(`other${index}`, 'note', 'n')));
    await expect(invalid()).rejects.toMatchObject({ status: 400 });
    expect(logged('debug', FALLBACK)).toEqual([costly]);
  });

  // A class hierarchy decides what the shapes target, so a change of it validates in full. Its commit
  // changes the fingerprint that its dry run read: both name the change, not the fingerprint.
  it('logs the fallback of a transaction that touches the shapes once, for its dry run and its commit', async () => {
    const { store, write, logged } = storeWithLog(true);
    await write([t('S', RDF_TYPE, SH + 'NodeShape'), t('S', SH + 'targetClass', 'A')]);
    for (const subclass of ['B', 'C']) {
      const insert = [t(subclass, RDFS_SUBCLASS_OF, 'A')];
      const { expectedStateHash } = await runAsSystem(() =>
        store.service.mutateTriples({ deleteTripleIds: [], insert, dryRun: true }),
      );
      await runAsSystem(() =>
        store.service.mutateTriples({
          deleteTripleIds: [],
          insert,
          dryRun: false,
          expectedStateHash,
        }),
      );
    }

    const touches = (of: string) =>
      `SHACL validation of a ${of} falls back to a full validation: the change touches the shapes`;
    expect(logged('log', FALLBACK)).toEqual([
      'SHACL validation of a write falls back to a full validation: the shapes are not known yet',
      touches('dry run'),
    ]);
    expect(logged('debug', FALLBACK)).toEqual([
      touches('write'),
      touches('dry run'),
      touches('write'),
    ]);
  });

  it('logs no fallback for a write that validates incrementally, nor in full mode', async () => {
    const incremental = storeWithLog(true);
    await incremental.write([t('S', RDF_TYPE, SH + 'NodeShape'), t('S', SH + 'targetClass', 'A')]);
    await incremental.write([t('a', RDF_TYPE, 'A')]);
    expect(incremental.logged('log', FALLBACK)).toEqual([
      'SHACL validation of a write falls back to a full validation: the shapes are not known yet',
    ]);
    expect(incremental.logged('debug', FALLBACK)).toEqual([]);

    vi.restoreAllMocks();
    const full = storeWithLog(false);
    await full.write([t('S', RDF_TYPE, SH + 'NodeShape'), t('S', SH + 'targetClass', 'A')]);
    await full.write([t('a', RDF_TYPE, 'A')]);
    expect([...full.logged('log', FALLBACK), ...full.logged('debug', FALLBACK)]).toEqual([]);
  });

  it('logs the start of the worker at debug, and its restart with why the previous one ended', async () => {
    const { store, write, logged } = storeWithLog(false);
    await write([t('a', RDF_TYPE, 'A')]);
    const first = (store.core as unknown as { worker: ChildProcess }).worker;
    expect(logged('debug', 'SHACL validation worker')).toEqual([
      `SHACL validation worker started (pid ${first.pid})`,
    ]);

    // Stopped from outside, between two validations.
    await new Promise<void>((resolve) => {
      first.once('close', () => resolve());
      first.kill('SIGTERM');
    });
    await write([t('b', RDF_TYPE, 'A')]);
    const second = (store.core as unknown as { worker: ChildProcess }).worker;
    expect(second).not.toBe(first);
    expect(logged('warn', 'SHACL validation worker')).toEqual([
      'SHACL validation worker ended between validations: signal SIGTERM',
    ]);
    expect(logged('log', 'SHACL validation worker')).toEqual([
      `SHACL validation worker restarted (pid ${second.pid}); the previous one ended: signal SIGTERM`,
    ]);
  });
});
