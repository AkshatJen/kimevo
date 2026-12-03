/**
 * How an anchor (`path#symbol`) and a piece of evidence (`path > describe > test`) resolve in a
 * file. Languages with an adapter are parsed, so a symbol must really be declared and a test title
 * really be a test's. Any other file falls back to plain text: the symbol or title must appear.
 */

import ts from 'typescript'

export type LanguageAdapter = {
  files: RegExp
  /** The names the file declares. */
  symbols: (fileName: string, source: string) => Set<string>
  /** Whether a dotted path (`MACHINE.actions.cancel`, `Role.SYSTEM`) resolves, member by member. */
  hasPath?: (fileName: string, source: string, path: string[]) => boolean
  /** The titles of the tests (and test groups) the file defines. */
  testTitles: (fileName: string, source: string) => Set<string>
}

const TEST_CALLS = ['describe', 'it', 'test']

function nameOf(node: ts.Node): string | undefined {
  const isNamed =
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isPropertySignature(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isShorthandPropertyAssignment(node)
  if (!isNamed || !node.name) {
    return undefined
  }
  return ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : undefined
}

function parse(fileName: string, source: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false)
}

/** The names a TypeScript/JavaScript file declares, at any depth, including object-literal keys. */
export function declaredSymbols(fileName: string, source: string): Set<string> {
  const names = new Set<string>()
  function visit(node: ts.Node): void {
    const name = nameOf(node)
    if (name !== undefined) {
      names.add(name)
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(fileName, source))
  return names
}

/** `describe`, `it` or `test` for a call to one of them (or `.only`, `.each(...)`, ...), else undefined. */
function testCallName(call: ts.CallExpression): string | undefined {
  let callee: ts.Expression = call.expression
  while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
    callee = callee.expression
  }
  return ts.isIdentifier(callee) && TEST_CALLS.includes(callee.text) ? callee.text : undefined
}

/** The titles of every `describe` / `it` / `test` call (and their `.only` / `.each` forms) in a file. */
export function testTitles(fileName: string, source: string): Set<string> {
  const titles = new Set<string>()
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && testCallName(node) !== undefined) {
      const first = node.arguments[0]
      if (first !== undefined && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
        titles.add(first.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(fileName, source))
  return titles
}

/** `x as const`, `x satisfies T`, `(x)`, `<T>x`: the expression inside. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = current.expression
  }
  return current
}

/** The object literal a value is, or that a call builds it from (`defineMachine({ ... })`). */
function objectOf(node: ts.Node | undefined): ts.ObjectLiteralExpression | undefined {
  if (node === undefined || !ts.isExpression(node)) {
    return undefined
  }
  const value = unwrap(node)
  if (ts.isObjectLiteralExpression(value)) {
    return value
  }
  if (ts.isCallExpression(value)) {
    return value.arguments.map((argument) => unwrap(argument)).find(ts.isObjectLiteralExpression)
  }
  return undefined
}

function memberName(name: ts.PropertyName | undefined): string | undefined {
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) ? name.text : undefined
}

/**
 * Whether `path` resolves in a TypeScript file: the first name is a top-level declaration (a
 * variable holding an object, or an enum), each further name a key of the object reached so far.
 */
export function hasMemberPath(fileName: string, source: string, path: string[]): boolean {
  const [head, ...rest] = path
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false)
  for (const statement of sourceFile.statements) {
    if (ts.isEnumDeclaration(statement) && statement.name.text === head) {
      return rest.length === 1 && statement.members.some((member) => memberName(member.name) === rest[0])
    }
    if (!ts.isVariableStatement(statement)) {
      continue
    }
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== head) {
        continue
      }
      let current: ts.Node | undefined = declaration.initializer
      for (const key of rest) {
        const object = objectOf(current)
        const property = object?.properties.find((each) => memberName(each.name) === key)
        if (property === undefined) {
          return false
        }
        current = ts.isPropertyAssignment(property) ? property.initializer : property
      }
      return true
    }
  }
  return false
}

export const typescriptAdapter: LanguageAdapter = {
  files: /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/,
  symbols: declaredSymbols,
  hasPath: hasMemberPath,
  testTitles,
}

export const ADAPTERS: LanguageAdapter[] = [typescriptAdapter]

function adapterFor(file: string): LanguageAdapter | undefined {
  return ADAPTERS.find((adapter) => adapter.files.test(file))
}

/**
 * Whether `file` declares `symbol`. A dotted symbol (`MACHINE.actions.cancel`, `Role.SYSTEM`) must
 * resolve member by member, so it cannot match an unrelated key of the same name.
 */
export function hasSymbol(file: string, source: string, symbol: string): boolean {
  const adapter = adapterFor(file)
  if (adapter === undefined) {
    return source.includes(symbol)
  }
  if (symbol.includes('.') && adapter.hasPath) {
    return adapter.hasPath(file, source, symbol.split('.'))
  }
  return adapter.symbols(file, source).has(symbol)
}

export function hasTestTitle(file: string, source: string, title: string): boolean {
  const adapter = adapterFor(file)
  return adapter ? adapter.testTitles(file, source).has(title) : source.includes(title)
}
