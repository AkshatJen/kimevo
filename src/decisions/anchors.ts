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

export const typescriptAdapter: LanguageAdapter = {
  files: /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/,
  symbols: declaredSymbols,
  testTitles,
}

export const ADAPTERS: LanguageAdapter[] = [typescriptAdapter]

function adapterFor(file: string): LanguageAdapter | undefined {
  return ADAPTERS.find((adapter) => adapter.files.test(file))
}

export function hasSymbol(file: string, source: string, symbol: string): boolean {
  const adapter = adapterFor(file)
  return adapter ? adapter.symbols(file, source).has(symbol) : source.includes(symbol)
}

export function hasTestTitle(file: string, source: string, title: string): boolean {
  const adapter = adapterFor(file)
  return adapter ? adapter.testTitles(file, source).has(title) : source.includes(title)
}
