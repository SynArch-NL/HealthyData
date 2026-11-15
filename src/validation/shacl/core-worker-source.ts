/** Plain JS keeps native ESM imports intact in the CommonJS build. No user code is executed. */
export const coreWorkerSource = String.raw`
const { parentPort } = require('node:worker_threads');
const { createHash } = require('node:crypto');
let cachedHash, cachedValidator, factory;
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const allowed = new Set(('targetClass targetNode targetSubjectsOf targetObjectsOf path property class datatype nodeKind minCount maxCount minExclusive minInclusive maxExclusive maxInclusive minLength maxLength pattern flags languageIn uniqueLang equals disjoint lessThan lessThanOrEquals not and or xone node qualifiedValueShape qualifiedMinCount qualifiedMaxCount qualifiedValueShapesDisjoint closed ignoredProperties hasValue in deactivated severity message name description order group defaultValue inversePath alternativePath zeroOrMorePath oneOrMorePath zeroOrOnePath').split(' '));
function fail(message) { const error = new Error(message); error.code = 'InvalidShapesGraph'; throw error; }
function checkShapes(dataset) {
  const all = [...dataset];
  const bySubject = new Map();
  for (const q of all) { const a = bySubject.get(q.subject.value) || []; a.push(q); bySubject.set(q.subject.value, a); }
  const roots = new Set(all.filter(q => (q.predicate.value.startsWith(SH) && (allowed.has(q.predicate.value.slice(SH.length)) || ['sparql','js','rule','target','expression','values'].some(name => q.predicate.value === SH+name))) || (q.predicate.value === RDF+'type' && [SH+'NodeShape', SH+'PropertyShape'].includes(q.object.value))).map(q => q.subject.value));
  const shapeNodes = new Set(), shapeQuads = new Set(), dependencies = new Map();
  function list(term) {
    const result = [], seen = new Set();
    while (term.value !== RDF+'nil') {
      if (seen.has(term.value)) fail('Cyclic RDF list'); seen.add(term.value);
      const qs = bySubject.get(term.value) || [];
      const first = qs.filter(q => q.predicate.value === RDF+'first');
      const rest = qs.filter(q => q.predicate.value === RDF+'rest');
      if (first.length !== 1 || rest.length !== 1) fail('Malformed RDF list at '+term.value);
      qs.forEach(q => shapeQuads.add(q)); result.push(first[0].object); term = rest[0].object;
    }
    return result;
  }
  function path(term, seen = new Set()) {
    const qs = bySubject.get(term.value) || [];
    const definitions = qs.filter(q => [SH+'inversePath', SH+'alternativePath', SH+'zeroOrMorePath', SH+'oneOrMorePath', SH+'zeroOrOnePath', RDF+'first'].includes(q.predicate.value));
    if (!definitions.length) { if (term.termType !== 'NamedNode') fail('Invalid SHACL path'); return; }
    if (seen.has(term.value)) fail('Cyclic SHACL path');
    const next = new Set([...seen, term.value]);
    if (definitions.length !== 1) fail('Ambiguous SHACL path');
    qs.forEach(q => shapeQuads.add(q));
    const def = definitions[0];
    if ([RDF+'first', SH+'alternativePath'].includes(def.predicate.value)) {
      const members = list(def.predicate.value === RDF+'first' ? term : def.object);
      if (members.length < 2) fail('SHACL sequence/alternative path requires at least two members');
      members.forEach(member => path(member, next));
    } else path(def.object, next);
  }
  function visit(id, stack = new Set()) {
    if (stack.has(id)) fail('Recursive shape dependency at '+id);
    if (shapeNodes.has(id)) return;
    shapeNodes.add(id);
    const next = new Set([...stack, id]);
    const qs = bySubject.get(id) || [];
    const refs = [];
    for (const q of qs) {
      shapeQuads.add(q);
      if (!q.predicate.value.startsWith(SH)) continue;
      const name = q.predicate.value.slice(SH.length);
      if (!allowed.has(name)) fail('Unsupported SHACL construct '+q.predicate.value);
      if (['class','datatype','nodeKind','targetClass','targetSubjectsOf','targetObjectsOf'].includes(name) && q.object.termType !== 'NamedNode') fail('SHACL '+name+' requires an IRI');
      if (name === 'nodeKind' && !['IRI','Literal','BlankNode','BlankNodeOrIRI','BlankNodeOrLiteral','IRIOrLiteral'].some(kind => q.object.value === SH+kind)) fail('Unknown SHACL node kind');
      if (['pattern','flags'].includes(name) && q.object.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#string') fail('SHACL '+name+' requires a string');
      if (['minCount','maxCount','minLength','maxLength','qualifiedMinCount','qualifiedMaxCount'].includes(name) && (!/^\d+$/.test(q.object.value) || q.object.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#integer')) fail('Invalid SHACL count '+name);
      if (['deactivated','closed','uniqueLang','qualifiedValueShapesDisjoint'].includes(name) && (q.object.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#boolean' || !['true','false','1','0'].includes(q.object.value))) fail('Invalid SHACL boolean '+name);
      // Until shacl-engine's result cache stops replaying a nested failure as conforming, a disjoint
      // count can leave out a value it should count, so the construct is refused rather than trusted.
      if (name === 'qualifiedValueShapesDisjoint' && ['true','1'].includes(q.object.value)) fail('Unsupported SHACL construct sh:qualifiedValueShapesDisjoint true: the engine can miscount disjoint qualified values');
      if (name === 'path') path(q.object);
      if (['equals','disjoint','lessThan','lessThanOrEquals','severity'].includes(name) && q.object.termType !== 'NamedNode') fail('SHACL '+name+' requires an IRI');
      if (['and','or','xone','in','languageIn','ignoredProperties'].includes(name)) {
        const members = list(q.object);
        if (name === 'languageIn' && members.some(t => t.datatype?.value !== 'http://www.w3.org/2001/XMLSchema#string')) fail('languageIn requires string list members');
        if (name === 'ignoredProperties' && members.some(t => t.termType !== 'NamedNode')) fail('ignoredProperties requires IRI list members');
        if (['and','or','xone'].includes(name) && members.some(t => t.termType === 'Literal')) fail('Logical shape list members must be resources');
        if (['and','or','xone'].includes(name)) refs.push(...members.map(t => t.value));
      }
      if (['property','node','not','qualifiedValueShape'].includes(name)) {
        if (q.object.termType === 'Literal') fail('Shape references must be resources');
        if (name === 'property' && (bySubject.get(q.object.value) || []).filter(t => t.predicate.value === SH+'path').length !== 1) fail('Property shape requires exactly one path');
        refs.push(q.object.value);
      }
    }
    const paths = qs.filter(q => q.predicate.value === SH+'path');
    if (paths.length > 1) fail('Property shape has multiple paths');
    for (const predicate of new Set(qs.filter(q => q.predicate.value.startsWith(SH)).map(q => q.predicate.value))) {
      if (['path','datatype','nodeKind','minCount','maxCount','minExclusive','minInclusive','maxExclusive','maxInclusive','minLength','maxLength','pattern','flags','uniqueLang','qualifiedValueShape','qualifiedMinCount','qualifiedMaxCount','qualifiedValueShapesDisjoint','closed','ignoredProperties','deactivated','severity'].some(name => predicate === SH+name) && qs.filter(q => q.predicate.value === predicate).length > 1) fail('Multiple SHACL parameter values for '+predicate);
    }
    if (qs.some(q => q.predicate.value === RDF+'type' && q.object.value === SH+'PropertyShape') && paths.length !== 1) fail('Property shape requires exactly one path');
    if (qs.some(q => q.predicate.value === RDF+'type' && q.object.value === SH+'NodeShape') && paths.length) fail('Node shape cannot have a path');
    if (!paths.length && qs.some(q => ['minCount','maxCount','uniqueLang','lessThan','lessThanOrEquals','qualifiedValueShape','qualifiedMinCount','qualifiedMaxCount'].some(name => q.predicate.value === SH+name))) fail('Property-only constraint on a node shape');
    if (qs.some(q => [SH+'qualifiedMinCount',SH+'qualifiedMaxCount'].includes(q.predicate.value)) && !qs.some(q => q.predicate.value === SH+'qualifiedValueShape')) fail('Qualified count requires qualifiedValueShape');
    for (const pattern of qs.filter(q => q.predicate.value === SH+'pattern')) {
      const flags = qs.find(q => q.predicate.value === SH+'flags')?.object.value || '';
      try { new RegExp(pattern.object.value,flags); } catch { fail('Invalid SHACL pattern or flags'); }
    }
    dependencies.set(id, refs);
    refs.forEach(ref => visit(ref, next));
  }
  roots.forEach(root => visit(root));
  // Reject extension declarations even if they have no conventional target.
  for (const q of all) if ((shapeNodes.has(q.subject.value) && q.predicate.value.startsWith(SH) && !allowed.has(q.predicate.value.slice(SH.length))) || q.predicate.value === 'http://www.w3.org/2002/07/owl#imports' || (q.predicate.value === RDF+'type' && [SH+'ConstraintComponent', SH+'JSConstraint', SH+'SPARQLConstraint', SH+'SPARQLTarget'].includes(q.object.value))) fail('Unsupported SHACL/import construct '+q.predicate.value);
  // sh:class includes rdfs:subClassOf semantics; preserve ontology triples for compilation.
  all.filter(q => q.predicate.value === 'http://www.w3.org/2000/01/rdf-schema#subClassOf').forEach(q => shapeQuads.add(q));
  return { quads: [...shapeQuads], roots: [...roots] };
}
function serialize(result) {
  const component = result.constraintComponent.value;
  const name = component.slice(SH.length).replace('ConstraintComponent','');
  const codes = { MinCount:'MinCountViolation', MaxCount:'MaxCountViolation', Class:'ClassMismatch', Datatype:'DatatypeMismatch', NodeKind:'NodeKindMismatch', In:'InViolation' };
  const path = result.path?.map(step => step.predicates?.map(p => p.value).join('|')).join('/');
  const parameter = key => result.shape.ptr.out([factory.namedNode(SH+key)]).term?.value;
  const extras = {};
  if (['MinCount','MaxCount'].includes(name)) extras.actualCount = new Set(result.focusNode.executeAll(result.path).terms.map(term => term.termType+':'+term.value)).size;
  if (name === 'Class') extras.expectedClass = parameter('class');
  if (name === 'Datatype') { extras.expectedDatatype = parameter('datatype')?.replace('http://www.w3.org/2001/XMLSchema#','xsd:').replace(RDF,'rdf:'); extras.actualDatatype = result.value?.term.datatype?.value.replace('http://www.w3.org/2001/XMLSchema#','xsd:').replace(RDF,'rdf:'); }
  if (name === 'NodeKind') { extras.expectedNodeKind = parameter('nodeKind')?.replace(SH,'sh:'); extras.actualNodeKind = result.value?.term.termType === 'NamedNode' ? 'iri' : result.value?.term.termType === 'BlankNode' ? 'blank' : 'literal'; }
  return { code: codes[name] || name+'Violation', shapeId: result.shape.ptr.term.value, sourceShape: result.shape.ptr.term.value, subject: result.focusNode.term.value, focusNode: result.focusNode.term.value, constraintComponent: component, severity: result.severity.value, ...(path ? {path} : {}), ...extras, message: result.message.map(m => m.value).join('; ') || 'SHACL '+name+' constraint failed', details: result.results.map(serialize) };
}
parentPort.on('message', async ({ triples, explicitShapes, subject, inspect, focus }) => {
  try {
    if (!factory) {
      const [model, datasets] = await Promise.all([import('@rdfjs/data-model'), import('@rdfjs/dataset')]);
      factory = Object.create(model.default);
      factory.dataset = datasets.default.dataset.bind(datasets.default);
    }
    const structuralNodes = new Set([...triples,...(explicitShapes || [])].filter(t => [RDF+'first',RDF+'rest',SH+'inversePath',SH+'alternativePath',SH+'zeroOrMorePath',SH+'oneOrMorePath',SH+'zeroOrOnePath'].includes(t.predicate.value)).map(t => t.subject.value));
    function term(t) { return t.type === 'iri' ? (structuralNodes.has(t.value) ? factory.blankNode(createHash('sha256').update(t.value).digest('hex')) : factory.namedNode(t.value)) : t.language ? factory.literal(t.value, t.language) : factory.literal(t.value, factory.namedNode(t.datatype || 'http://www.w3.org/2001/XMLSchema#string')); }
    const data = factory.dataset(triples.map(t => factory.quad(term(t.subject), term(t.predicate), term(t.object))));
    const source = explicitShapes ? factory.dataset(explicitShapes.map(t => factory.quad(term(t.subject), term(t.predicate), term(t.object)))) : data;
    const shapes = checkShapes(source);
    const hash = createHash('sha256').update(JSON.stringify(shapes.quads.map(q => [q.subject.value,q.predicate.value,q.object.value,q.object.datatype?.value,q.object.language]).sort())).digest('hex');
    if (hash !== cachedHash) {
      const { Validator } = await import('shacl-engine');
      cachedValidator = new Validator(factory.dataset(shapes.quads), { factory, details: true });
      cachedHash = hash;
    }
    const { PathList } = await import('grapoi');
    const targetContext = { focusNode: new PathList({dataset:data,factory}) };
    // With focus nodes (incremental validation), the data is a subgraph around them. Each shape
    // validates only its targets among them, with everything that follows from them, such as the
    // results of nested shapes, which name a value node as focus node.
    const focusSet = focus ? new Set(focus) : undefined;
    const counts = term => (!subject || term.value === subject) && (!focusSet || focusSet.has(term.value));
    const appliedShapeIds = [];
    const reportResults = [];
    for (const shape of [...cachedValidator.shapes.values()]) {
      const targets = (await shape.resolveTargets(targetContext)).terms.filter(counts);
      if (shape.deactivated || targets.length === 0) continue;
      appliedShapeIds.push(shape.ptr.term.value);
      if (focusSet) reportResults.push(...(await cachedValidator.validate({dataset:data,terms:targets}, [shape.ptr])).results);
    }
    if (!focusSet) reportResults.push(...(await cachedValidator.validate({dataset:data})).results);
    const results = reportResults.map(serialize);
    const errors = results.filter(r => r.severity === SH+'Violation');
    const shapeSubjects = new Set(shapes.quads.map(q => q.subject.value));
    parentPort.postMessage({ result: { valid: errors.length === 0, conforms: reportResults.length === 0, errors, warnings: results.filter(r => r.severity !== SH+'Violation'), appliedShapeIds, ...(inspect ? {shapeTriples:triples.filter(t => shapeSubjects.has(term(t.subject).value))} : {}) } });
  } catch (error) { parentPort.postMessage({ error: { code: error.code || 'ValidationEngineFailure', message: error.message } }); }
});
`;
