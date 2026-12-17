import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';

// Finds violations of the rules of AGENTS.md in the code of src/, through the TypeScript compiler API
// and its type checker. Each function returns one line per violation, without a line number, so that
// the known ones in source-rules.spec.ts stay valid when code moves within its file.

const ROOT = process.cwd();

export interface Source {
  files: ts.SourceFile[];
  checker: ts.TypeChecker;
  program: ts.Program;
}

/** The code of src/, with `extra` files (path from the repository root to content) added to it. */
export function loadSource(extra: Record<string, string> = {}, previous?: Source): Source {
  const config = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), { noEmit: true }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(String(diagnostic.messageText)); } })!;
  const added = new Map(Object.entries(extra).map(([path, text]) => [toPosix(join(ROOT, path)), text]));
  const host = ts.createCompilerHost(config.options);
  const { fileExists, readFile } = host;
  host.fileExists = (path) => added.has(toPosix(path)) || fileExists(path);
  host.readFile = (path) => added.get(toPosix(path)) ?? readFile(path);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (path, options, ...rest) => {
    const text = added.get(toPosix(path));
    return text === undefined ? previous?.program.getSourceFile(path) ?? getSourceFile(path, options, ...rest) : ts.createSourceFile(path, text, options, true);
  };
  const names = [...config.fileNames.filter((path) => pathOf(path).startsWith('src/')), ...added.keys()];
  const program = ts.createProgram(names, config.options, host);
  return { program, checker: program.getTypeChecker(), files: program.getSourceFiles().filter((file) => pathOf(file.fileName).startsWith('src/')) };
}

const toPosix = (path: string): string => path.split(sep).join('/');
/** A path from the repository root, with forward slashes. */
const pathOf = (path: string): string => toPosix(relative(ROOT, path));

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function collect(source: Source, find: (node: ts.Node, path: string) => string | readonly string[] | undefined): string[] {
  const found: string[] = [];
  for (const file of source.files) {
    const path = pathOf(file.fileName);
    walk(file, (node) => found.push(...[find(node, path) ?? []].flat()));
  }
  return found.sort();
}

// ---------------------------------------------------------------------------------------- layers

/** The module a node names: an import or re-export, with or without `type`, a dynamic import, an import type or a `require`. */
function moduleOf(node: ts.Node): string | undefined {
  let name: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) name = node.moduleSpecifier;
  else if (ts.isExternalModuleReference(node)) name = node.expression;
  else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) name = node.argument.literal;
  else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require')) name = node.arguments[0];
  return name && ts.isStringLiteralLike(name) ? name.text : undefined;
}

/** Imports that a layer may not have: the layer, and what it may not import. */
const FORBIDDEN_IMPORTS: ReadonlyArray<readonly [layer: RegExp, imported: RegExp]> = [
  [/^src\/domain\//, /^src\/(?!domain\/)|^@nestjs\/|^pg$/],
  [/^src\/infrastructure\//, /^src\/api\//],
  [/^src\/auth\//, /^src\/infrastructure\/db\//],
  [/^src\/infrastructure\/db\//, /^src\/auth\//],
];

export function forbiddenImports(source: Source): string[] {
  return collect(source, (node, path) => {
    const module = moduleOf(node);
    if (module === undefined) return undefined;
    const target = module.startsWith('.') ? pathOf(join(ROOT, dirname(path), module)) : module;
    return FORBIDDEN_IMPORTS.some(([layer, imported]) => layer.test(path) && imported.test(target)) ? `${path} imports ${target}` : undefined;
  });
}

// ------------------------------------------------------------------------------------------- SQL

/** The repositories, and the adapters that hold SQL without being called a repository. */
const SQL_FILES = /^src\/(infrastructure|validation\/shacl)\/(.*\/)?[^/]+\.repository\.ts$|^src\/infrastructure\/db\/database\.service\.ts$|^src\/validation\/shacl\/core-dataset\.ts$/;
/**
 * A statement, or a part of one with a quoted name. In upper case anywhere in the text, with single
 * spaces; in lower case, where English has the same words, only at its start.
 */
const SQL = /(^|[\s(;])(SELECT |INSERT INTO |UPDATE \S+ SET |DELETE FROM |MERGE INTO |TRUNCATE |LOCK TABLE |(CREATE|ALTER|DROP) [A-Z]+ |SET (LOCAL|ROLE) |WITH (RECURSIVE )?"|(FROM|JOIN|INTO|WHERE|AND|ON|ORDER BY|GROUP BY) "|(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b)|\bpg_\w+\(|^(select |insert into |update \S+ set |delete from |truncate |(begin|commit|rollback)$)/;

/** The text of a literal, a template (`…` for what it fills in) or a concatenation of them. */
function textOf(node: ts.Node): string {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => '…' + span.literal.text).join('');
  if (isConcatenation(node)) return textOf(node.left) + textOf(node.right);
  return '…';
}
const isConcatenation = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const start = (text: string): string => oneLine(text).slice(0, 70);

export function sqlOutsideAdapters(source: Source): string[] {
  return collect(source, (node, path) => {
    if (SQL_FILES.test(path) || !(ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || isConcatenation(node)) || isConcatenation(node.parent)) return undefined;
    const text = textOf(node);
    return SQL.test(oneLine(text)) ? `${path}: ${start(text)}` : undefined;
  });
}

// ------------------------------------------------------------------------------------- injection

const decoratorsOf = (node: ts.Node): string[] =>
  (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []).map(({ expression }) => (ts.isCallExpression(expression) ? expression.expression : expression).getText());

/** Constructor parameters of an injectable that may be undefined or have a default, without `@Optional()`: Nest always fills them or fails. */
export function optionalInjections(source: Source): string[] {
  return collect(source, (node, path) => {
    if (!ts.isConstructorDeclaration(node)) return undefined;
    const injectable = decoratorsOf(node.parent).length > 0 || node.parameters.some((parameter) => decoratorsOf(parameter).includes('Inject'));
    return node.parameters
      .filter((parameter) => injectable && !decoratorsOf(parameter).includes('Optional')
        && (parameter.questionToken || parameter.initializer || hasFlag(source.checker.getTypeAtLocation(parameter), ts.TypeFlags.Undefined)))
      .map((parameter) => `${path}: ${node.parent.name?.text ?? 'class'}.${parameter.name.getText()}`);
  });
}

const hasFlag = (type: ts.Type, flag: ts.TypeFlags): boolean => (type.isUnion() ? type.types : [type]).some((part) => (part.flags & flag) !== 0);

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) || ts.isAwaitExpression(node) ? unwrap(node.expression) : node;
}

/**
 * `x as Partial<…>` where x is an injected collaborator: a constructor parameter, or a constant that
 * holds one. It asks whether a method exists that the injected class always has. The same cast of
 * anything else is a type guard: the socket, the stream or the server that a library hands over is
 * typed wider than what it may be.
 */
export function probedCollaborators(source: Source): string[] {
  const injected = (node: ts.Expression): boolean => {
    const expression = unwrap(node);
    const declaration = source.checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expression) ? expression.name : expression)?.valueDeclaration;
    if (!declaration) return false;
    if (ts.isParameter(declaration)) return ts.isConstructorDeclaration(declaration.parent);
    return ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined && injected(declaration.initializer);
  };
  return collect(source, (node, path) =>
    (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && ts.isTypeReferenceNode(node.type) && node.type.typeName.getText() === 'Partial' && injected(node.expression)
      ? `${path}: ${node.getText()}` : undefined);
}

// ------------------------------------------------------------------------------------- constants

/** Each place in a string, template, number or bigint of src/ where `pattern` matches, with the text it matched. */
export function literals(source: Source, pattern: RegExp): string[] {
  return collect(source, (node, path) => {
    const literal = ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
    // TypeScript writes a number without separators and in decimal, whatever the source has.
    return literal ? [...node.text.matchAll(pattern)].map(([match]) => `${path}: ${match}`) : undefined;
  });
}

// ------------------------------------------------------------------------------------------ logs

const LOG_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug', 'verbose', 'trace', 'fatal']);
const LOGGERS = new Set(['Logger', 'ConsoleLogger', 'LoggerService', 'Console']);
const ESCAPING = new Set(['escapeLogText', 'stackForLog']);
const LOG_TEXT = 'src/common/log-text.ts';

/** The parameters of the functions entered so far, with the argument each one has. */
type Scope = ReadonlyMap<ts.Symbol, { argument: ts.Expression | undefined; scope: Scope }>;

/**
 * Logger calls that receive the text of an error without `escapeLogText` or `stackForLog`: its
 * message, its stack, or the error itself as text. The text is followed through constants,
 * assignments, the results of functions in src/, and parameters to the calls that fill them.
 */
export function unescapedErrorsInLogs(source: Source): string[] {
  const { checker } = source;
  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const nameOfCallee = (call: ts.CallExpression): ts.Node => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression);

  const calls = new Map<ts.Symbol, ts.CallExpression[]>();
  const assignments = new Map<ts.Symbol, ts.Expression[]>();
  const add = <T>(map: Map<ts.Symbol, T[]>, symbol: ts.Symbol | undefined, item: T) => symbol && map.set(symbol, [...(map.get(symbol) ?? []), item]);
  for (const file of source.files) {
    walk(file, (node) => {
      if (ts.isCallExpression(node)) add(calls, symbolOf(nameOfCallee(node)), node);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) add(assignments, symbolOf(ts.isPropertyAccessExpression(node.left) ? node.left.name : node.left), node.right);
    });
  }

  /** An `Error`, or a value that may be one because its type says nothing about it. */
  const mayBeError = (node: ts.Expression): boolean => [node, unwrap(node)].some((expression) => {
    const type = checker.getTypeAtLocation(expression);
    return hasFlag(type, ts.TypeFlags.Any | ts.TypeFlags.Unknown)
      || (type.isUnion() ? type.types : [type]).some((part) => ['name', 'message', 'stack'].every((property) => checker.getPropertyOfType(part, property)));
  });

  const functionOf = (symbol: ts.Symbol | undefined): ts.FunctionLikeDeclaration | undefined => {
    for (const declaration of symbol?.declarations ?? []) {
      const candidate = ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration) ? declaration.initializer : declaration;
      if (candidate && ts.isFunctionLike(candidate) && 'body' in candidate && candidate.body && pathOf(candidate.getSourceFile().fileName).startsWith('src/')) return candidate as ts.FunctionLikeDeclaration;
    }
    return undefined;
  };
  const resultsOf = (fn: ts.FunctionLikeDeclaration): ts.Expression[] => {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const results: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) results.push(node.expression);
      ts.forEachChild(node, visit);
    };
    visit(fn.body);
    return results;
  };
  /** What fills a parameter whose function was not entered through a call: the arguments of every call of it. */
  const argumentsFor = (parameter: ts.ParameterDeclaration): ts.Expression[] => {
    const fn = parameter.parent;
    const index = fn.parameters.indexOf(parameter);
    const name = ts.isVariableDeclaration(fn.parent) || ts.isPropertyDeclaration(fn.parent) ? fn.parent.name : fn.name;
    const callers = name ? calls.get(symbolOf(name)!) ?? [] : [];
    // A callback given to a function of src/: the calls of the parameter that holds it there.
    if (ts.isCallExpression(fn.parent)) {
      const holder = functionOf(symbolOf(nameOfCallee(fn.parent)))?.parameters[fn.parent.arguments.indexOf(fn as unknown as ts.Expression)];
      if (holder) callers.push(...(calls.get(symbolOf(holder.name)!) ?? []));
    }
    return callers.flatMap((call) => call.arguments[index] ?? []);
  };

  const visiting = new Set<ts.Node>();
  const first = (nodes: Iterable<ts.Expression | undefined>, find: (node: ts.Expression) => string | undefined): string | undefined => {
    for (const node of nodes) {
      const text = node && find(node);
      if (text) return text;
    }
    return undefined;
  };
  /** The unescaped error text that becomes part of a line when `node` is written as text. */
  const written = (node: ts.Expression, scope: Scope): string | undefined => errorText(node, scope) ?? (mayBeError(node) ? node.getText() : undefined);

  /** The unescaped error text that `node` holds, as the code that takes it from the error. */
  const errorText = (expression: ts.Expression, scope: Scope): string | undefined => {
    const node = unwrap(expression);
    if (visiting.has(node) || !hasText(node)) return undefined;
    visiting.add(node);
    try {
      if (ts.isPropertyAccessExpression(node)) {
        if (['message', 'stack'].includes(node.name.text) && mayBeError(node.expression)) return node.getText();
        return first(assignments.get(symbolOf(node.name)!) ?? [], (value) => errorText(value, scope));
      }
      if (ts.isTemplateExpression(node)) return first(node.templateSpans.map((span) => span.expression), (span) => written(span, scope));
      if (isConcatenation(node)) return first([node.left, node.right], (side) => written(side, scope));
      if (ts.isBinaryExpression(node)) return first([node.left, node.right], (side) => errorText(side, scope));
      if (ts.isConditionalExpression(node)) return first([node.whenTrue, node.whenFalse], (branch) => errorText(branch, scope));
      if (ts.isArrayLiteralExpression(node)) return first(node.elements, (element) => written(ts.isSpreadElement(element) ? element.expression : element, scope));
      if (ts.isObjectLiteralExpression(node)) {
        return first(node.properties.map((property) => (ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : ts.isSpreadAssignment(property) ? property.expression : undefined)), (value) => written(value, scope));
      }
      if (ts.isCallExpression(node)) return resultOf(node, scope);
      return ts.isIdentifier(node) ? valueOf(node, scope) : undefined;
    } finally {
      visiting.delete(node);
    }
  };
  const hasText = (node: ts.Expression): boolean => {
    const type = checker.getTypeAtLocation(node);
    return !(type.isUnion() ? type.types : [type]).every((part) => part.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  };
  const resultOf = (call: ts.CallExpression, scope: Scope): string | undefined => {
    const symbol = symbolOf(nameOfCallee(call));
    const fn = functionOf(symbol);
    if (fn && ESCAPING.has(symbol!.name) && pathOf(fn.getSourceFile().fileName) === LOG_TEXT) return undefined;
    if (fn) {
      const inner = new Map(scope);
      fn.parameters.forEach((parameter, index) => inner.set(symbolOf(parameter.name)!, { argument: call.arguments[index], scope }));
      return first(resultsOf(fn), (result) => errorText(result, inner));
    }
    // A function of a library, such as String(error), error.toString() or text.slice(…).
    return first([...call.arguments, ts.isPropertyAccessExpression(call.expression) ? call.expression.expression : undefined], (part) => written(part, scope));
  };
  const valueOf = (node: ts.Identifier, scope: Scope): string | undefined => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : symbolOf(node);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration) return undefined;
    const entered = scope.get(symbol);
    if (entered) return entered.argument && errorText(entered.argument, entered.scope);
    if (ts.isBindingElement(declaration)) {
      const name = (declaration.propertyName ?? declaration.name).getText();
      const holder = declaration.parent.parent;
      return ['message', 'stack'].includes(name) && ts.isVariableDeclaration(holder) && holder.initializer && mayBeError(holder.initializer) ? `${holder.initializer.getText()}.${name}` : undefined;
    }
    const values = [...(assignments.get(symbol) ?? []), ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined, ...(ts.isParameter(declaration) ? argumentsFor(declaration) : [])];
    return first(values, (value) => errorText(value, scope));
  };

  return collect(source, (node, path) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || !LOG_METHODS.has(node.expression.name.text)) return undefined;
    const receiver = checker.getNonNullableType(checker.getTypeAtLocation(node.expression.expression));
    if (!LOGGERS.has(receiver.symbol?.name ?? '')) return undefined;
    const text = first(node.arguments, (argument) => written(argument, new Map()));
    const line = textOf(node.arguments[0]!);
    return text && `${path}: "${start(line === '…' ? node.arguments[0]!.getText() : line)}" with ${text}`;
  });
}
