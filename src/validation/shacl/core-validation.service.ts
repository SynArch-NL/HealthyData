import { BadRequestException, Inject, Injectable, ServiceUnavailableException, type OnModuleDestroy } from '@nestjs/common';
import { Worker } from 'node:worker_threads';
import { APP_CONFIG } from '../../infrastructure/db/database.constants';
import { DatabaseService, type QueryExecutor } from '../../infrastructure/db/database.service';
import type { AppConfig } from '../env.schema';
import { CoreDatasetRepository, validationLock, type CoreTriple } from './core-dataset';
import { coreWorkerSource } from './core-worker-source';
import type { ShapeDefinition } from './shape-definition';
import type { ShapeValidationResult } from './validation.types';
import { ValidationFailedException } from './validation.exception';

@Injectable()
export class CoreValidationService implements OnModuleDestroy {
  private worker: Worker | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(@Inject(CoreDatasetRepository) readonly datasets: CoreDatasetRepository, @Inject(DatabaseService) private readonly database: DatabaseService, @Inject(APP_CONFIG) readonly config: AppConfig) {}

  capabilities() {
    return { engine: 'shacl-engine', engineVersion: '1.1.2', profile: 'SHACL Core 1.0', storage: 'OneDB triples', unsupported: ['SHACL-SPARQL', 'SHACL-JS', 'SHACL-AF', 'network imports', 'recursive shapes'], limits: { mutationTimeoutMs: this.config.SHACL_MUTATION_TIMEOUT_MS, auditTimeoutMs: this.config.SHACL_AUDIT_TIMEOUT_MS, maxDataTriples: this.config.SHACL_MAX_DATA_TRIPLES, workerMaxOldGenerationMb: this.config.SHACL_WORKER_MAX_OLD_GENERATION_MB } };
  }

  async audit(): Promise<ShapeValidationResult> {
    return this.database.transaction(async executor => {
      await executor.query(validationLock);
      return this.validate(await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES), true);
    });
  }

  async assertDatabase(executor?: QueryExecutor): Promise<void> {
    const result = await this.validate(await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES));
    if (!result.valid) throw new ValidationFailedException(result);
  }

  async inspectShapes() {
    return this.validate(await this.datasets.read(this.database, this.config.SHACL_MAX_DATA_TRIPLES), true, undefined, undefined, true);
  }

  async resolved(subject: string, executor?: QueryExecutor): Promise<ShapeValidationResult> {
    const result = await this.validate(await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES), true, undefined, subject);
    const errors = result.errors.filter(error => error.subject === subject);
    return { ...result, valid: errors.length === 0, errors, warnings: result.warnings?.filter(error => error.subject === subject) ?? [] };
  }

  async explicit(subject: string, shape: ShapeDefinition, executor?: QueryExecutor): Promise<ShapeValidationResult> {
    const data = await this.datasets.read(executor, this.config.SHACL_MAX_DATA_TRIPLES);
    const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#', SH = 'http://www.w3.org/ns/shacl#', XSD = 'http://www.w3.org/2001/XMLSchema#';
    if (!data.some(t => t.subject.value === subject && t.predicate.value === RDF+'type' && t.object.value === shape.targetClass)) return { valid: false, errors: [{ code: 'TargetClassMismatch', shapeId: shape.id, subject, message: 'Subject does not match explicit targetClass' }], appliedShapeIds: [shape.id] };
    const shapes: CoreTriple[] = [];
    const add = (s: string, p: string, o: string, literal = false, datatype = XSD+'string') => shapes.push({ id: String(shapes.length), subject: {type:'iri',value:s}, predicate:{type:'iri',value:p}, object: literal ? {type:'literal',value:o,datatype} : {type:'iri',value:o} });
    add(shape.id, RDF+'type', SH+'NodeShape'); add(shape.id, SH+'targetNode', subject);
    for (const [i, property] of shape.properties.entries()) {
      const id = shape.id+'/property/'+i;
      add(shape.id, SH+'property', id); add(id, SH+'path', property.path);
      for (const name of ['class','datatype','nodeKind'] as const) if (property[name]) add(id, SH+name, property[name]!.replace(/^xsd:/,XSD).replace(/^sh:/,SH));
      for (const name of ['minCount','maxCount'] as const) if (property[name] !== undefined) add(id, SH+name, String(property[name]), true, XSD+'integer');
      if (property.in) {
        add(id, SH+'in', property.in.length ? id+'/list/0' : RDF+'nil');
        property.in.forEach((value,index) => { const node = id+'/list/'+index; add(node,RDF+'first',String(value.rawValue),value.rdfTermType === 'literal',value.rdfDatatype?.replace(/^xsd:/,XSD) ?? XSD+'string'); add(node,RDF+'rest',index+1 === property.in!.length ? RDF+'nil' : id+'/list/'+(index+1)); });
      }
    }
    return this.validate(data, true, shapes);
  }

  validate(triples: CoreTriple[], audit = false, explicitShapes?: CoreTriple[], subject?: string, inspect = false): Promise<ShapeValidationResult> {
    if (triples.length > this.config.SHACL_MAX_DATA_TRIPLES) return Promise.reject(new ServiceUnavailableException({ code:'ValidationResourceLimit',message:'SHACL dataset triple limit exceeded',retryable:false }));
    const run = () => new Promise<ShapeValidationResult>((resolve,reject) => {
      const worker = this.worker ??= new Worker(coreWorkerSource, { eval: true, resourceLimits: { maxOldGenerationSizeMb: this.config.SHACL_WORKER_MAX_OLD_GENERATION_MB } });
      const timeout = setTimeout(() => { this.worker = undefined; void worker.terminate(); cleanup(); reject(new ServiceUnavailableException({ code:'ValidationTimeout',message:'SHACL validation time limit exceeded',retryable:false })); }, audit ? this.config.SHACL_AUDIT_TIMEOUT_MS : this.config.SHACL_MUTATION_TIMEOUT_MS);
      const cleanup = () => { clearTimeout(timeout); worker.off('message', onMessage); worker.off('error', onError); worker.off('exit',onExit); };
      const onMessage = (response: { result?: ShapeValidationResult; error?: {code:string;message:string} }) => {
        cleanup();
        if (response.error) reject(response.error.code === 'InvalidShapesGraph' ? new BadRequestException(response.error) : new ServiceUnavailableException(response.error));
        else resolve(response.result!);
      };
      const onError = (error: Error) => { cleanup(); this.worker = undefined; reject(new ServiceUnavailableException({code:'ValidationEngineFailure',message:error.message,retryable:false})); };
      const onExit = (code: number) => onError(new Error('Validation worker exited: '+code));
      worker.once('message', onMessage); worker.once('error', onError); worker.once('exit',onExit);
      worker.postMessage({triples,explicitShapes,subject,inspect});
    });
    const result = this.queue.then(run,run); this.queue = result.catch(() => undefined); return result;
  }

  async onModuleDestroy() { await this.worker?.terminate(); this.worker = undefined; }
}
