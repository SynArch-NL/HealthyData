import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { beforeAll,afterAll,beforeEach,describe,it,expect } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureHttpApp } from '../src/app.setup';
import { DatabaseService } from '../src/infrastructure/db/database.service';
import { authenticateAsTestClient } from './auth/test-client.helper';
import { configureOneDbTestEnv,ensureOneDbTestDatabase,ensureOneDbTestSchema,resetOneDbTestData } from './onedb-test-db';

const iri=(value:string)=>({term:'<'+value+'>'});
const t=(s:string,p:string,o:string,literal=false)=>({subject:iri(s),predicate:iri(p),object:literal?{term:JSON.stringify(o)}:iri(o)});
const base='https://transaction.test/',SH='http://www.w3.org/ns/shacl#',RDF='http://www.w3.org/1999/02/22-rdf-syntax-ns#';
describe('Core validation and atomic triple transactions',()=>{
  let app:NestFastifyApplication,db:DatabaseService;
  beforeAll(async()=>{
    configureOneDbTestEnv();await ensureOneDbTestDatabase();process.env.TRIPLE_MUTATION_TOKEN='test-mutation-token';
    const module=await Test.createTestingModule({imports:[AppModule]}).compile();
    app=module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());configureHttpApp(app,{enableSwagger:false});authenticateAsTestClient(app);await app.init();await app.getHttpAdapter().getInstance().ready();db=module.get(DatabaseService);await ensureOneDbTestSchema(db);
  });
  beforeEach(async()=>{await resetOneDbTestData(db);});
  afterAll(async()=>{await app?.close();delete process.env.TRIPLE_MUTATION_TOKEN;});
  const batch=async(items:unknown[],mode='all-or-nothing')=>app.inject({method:'POST',url:'/triples/batch',payload:{mode,items}});
  const mutate=async(body:object,token='test-mutation-token')=>app.inject({method:'POST',url:'/triples/transaction',headers:{'x-triple-mutation-token':token},payload:body});
  async function maxOne(){expect((await batch([t(base+'S',RDF+'type',SH+'NodeShape'),t(base+'S',SH+'targetNode',base+'a'),t(base+'S',SH+'property',base+'P'),t(base+'P',SH+'path',base+'value'),{...t(base+'P',SH+'maxCount','1',true),object:{term:'1'}}])).statusCode).toBe(201);}
  it('requires credentials; the deprecated management token alone still grants the route',async()=>{
    const anonymous=(token?:string)=>app.inject({method:'POST',url:'/triples/transaction',headers:{authorization:'',...(token?{'x-triple-mutation-token':token}:{})},payload:{deleteTripleIds:[],insert:[],dryRun:true}});
    expect((await anonymous()).statusCode).toBe(401);expect((await anonymous('wrong')).statusCode).toBe(401);
    expect((await anonymous('test-mutation-token')).statusCode).toBe(200);
  });
  it('previews without writing, replaces exact triples and rejects stale hashes',async()=>{
    await maxOne();const old=(await batch([t(base+'a',base+'value','old',true)])).json().items[0].triple.tripleId;
    const request={deleteTripleIds:[old],insert:[t(base+'a',base+'value','new',true)]};
    const preview=await mutate({...request,dryRun:true});expect(preview.statusCode).toBe(200);expect(preview.json().validation.valid).toBe(true);
    expect((await app.inject({method:'GET',url:'/triples/'+old})).statusCode).toBe(200);
    expect((await mutate({...request,dryRun:false,expectedStateHash:'0'.repeat(64)})).statusCode).toBe(409);
    const result=await mutate({...request,dryRun:false,expectedStateHash:preview.json().expectedStateHash});expect(result.statusCode).toBe(200);
    expect((await app.inject({method:'GET',url:'/triples/'+old})).statusCode).toBe(404);
    expect((await mutate({...request,dryRun:false,expectedStateHash:preview.json().expectedStateHash})).statusCode).toBe(409);
  });
  it('rejects invalid candidates and rolls back all-or-nothing writes',async()=>{
    await maxOne();const request={deleteTripleIds:[],insert:[t(base+'a',base+'value','first',true),t(base+'a',base+'value','second',true)]};
    const preview=await mutate({...request,dryRun:true});expect(preview.json().validation.valid).toBe(false);
    expect((await mutate({...request,dryRun:false,expectedStateHash:preview.json().expectedStateHash})).statusCode).toBe(400);
    expect((await batch(request.insert)).statusCode).toBe(400);
    const audit=await app.inject({method:'POST',url:'/validation/dataset'});expect(audit.json().valid).toBe(true);
  });
  it('serializes concurrent writes and validates each best-effort item',async()=>{
    await maxOne();const responses=await Promise.all([batch([t(base+'a',base+'value','first',true)]),batch([t(base+'a',base+'value','second',true)])]);
    expect(responses.map(r=>r.statusCode).sort()).toEqual([201,400]);
    const result=await batch([t(base+'a',base+'value','third',true),t(base+'b',base+'value','free',true)],'best-effort');expect(result.json()).toMatchObject({succeeded:1,failed:1});
  });
  it('detects indirect effects and malformed schema edits before commit',async()=>{
    const items=[t(base+'S',RDF+'type',SH+'NodeShape'),t(base+'S',SH+'targetObjectsOf',base+'link'),t(base+'S',SH+'class',base+'Person')];
    expect((await batch(items)).statusCode).toBe(201);
    expect((await batch([t(base+'source',base+'link',base+'missing')])).statusCode).toBe(400);
    expect((await batch([t(base+'source',base+'link',base+'person'),t(base+'person',RDF+'type',base+'Person')])).statusCode).toBe(201);
    expect((await batch([t(base+'Bad',RDF+'type',SH+'NodeShape'),t(base+'Bad',SH+'or',base+'not-list')])).statusCode).toBe(400);
    expect((await app.inject({method:'POST',url:'/validation/dataset'})).json().valid).toBe(true);
  });
});
