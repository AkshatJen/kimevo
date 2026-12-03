/**
 * Facts about one TypeScript/JavaScript file: what it imports (resolved to repo files with the
 * TypeScript compiler's module resolution and the nearest tsconfig), what it exports, which GraphQL
 * operations it resolves (keys of a `Query` / `Mutation` / `Subscription` object), which tables
 * its SQL strings name, and the table DDL its strings hold.
 */

import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'

import { tablesIn } from './sql'

/** One import of a repo file. `names` are the imported names; `*` stands for the whole module. */
export type ImportEdge = { target: string; names: string[] }

export type FileFacts = { imports: ImportEdge[]; exports: string[]; resolvers: string[]; tables: string[] }

export const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/

type Resolve = (specifier: string, fromFile: string) => string | undefined

/** A module resolver for the repo at `root`: repo-relative target, or undefined for packages outside it. */
export function createResolver(root: string): Resolve {
  const realRoot = realpathSync(root)
  const optionsByConfig = new Map<string, ts.CompilerOptions>()
  const configByDir = new Map<string, string | undefined>()
  const cache = ts.createModuleResolutionCache(realRoot, (name) => name)
  // Reading a tsconfig must not list the project's files: only its compiler options matter here.
  const host: ts.ParseConfigHost = { ...ts.sys, readDirectory: () => [] }

  const nearestConfig = (dir: string): string | undefined => {
    if (configByDir.has(dir)) {
      return configByDir.get(dir)
    }
    const candidate = path.join(dir, 'tsconfig.json')
    const found = existsSync(candidate)
      ? candidate
      : dir === realRoot || path.dirname(dir) === dir
        ? undefined
        : nearestConfig(path.dirname(dir))
    configByDir.set(dir, found)
    return found
  }

  const optionsFor = (configFile: string | undefined): ts.CompilerOptions => {
    const key = configFile ?? ''
    const known = optionsByConfig.get(key)
    if (known) {
      return known
    }
    let options: ts.CompilerOptions = { moduleResolution: ts.ModuleResolutionKind.Node10 }
    if (configFile) {
      const read = ts.readConfigFile(configFile, ts.sys.readFile)
      if (!read.error) {
        options = ts.parseJsonConfigFileContent(read.config, host, path.dirname(configFile)).options
      }
    }
    options = { ...options, allowJs: true, noEmit: true }
    optionsByConfig.set(key, options)
    return options
  }

  return (specifier, fromFile) => {
    const absolute = path.join(realRoot, fromFile)
    const options = optionsFor(nearestConfig(path.dirname(absolute)))
    const resolved = ts.resolveModuleName(specifier, absolute, options, ts.sys, cache).resolvedModule?.resolvedFileName
    if (resolved === undefined) {
      return undefined
    }
    let real: string
    try {
      real = realpathSync(resolved)
    } catch {
      return undefined
    }
    const relative = path.relative(realRoot, real).split(path.sep).join('/')
    return relative.startsWith('..') || relative.includes('node_modules/') ? undefined : relative
  }
}

function hasExport(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
}

function hasDefault(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
}

const RESOLVER_ROOTS = ['Query', 'Mutation', 'Subscription']

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined
}

export function fileFacts(file: string, source: string, resolve: Resolve, knownTables: ReadonlySet<string>): FileFacts {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false)
  const imports = new Map<string, Set<string>>()
  const exports = new Set<string>()
  const resolvers = new Set<string>()
  const tables = new Set<string>()

  const addImport = (specifier: string, names: string[]): void => {
    const target = resolve(specifier, file)
    if (target === undefined || target === file) {
      return
    }
    const known = imports.get(target) ?? new Set<string>()
    names.forEach((name) => known.add(name))
    imports.set(target, known)
  }
  const sql = (text: string): void => {
    if (knownTables.size > 0) {
      tablesIn(text, knownTables).forEach((table) => tables.add(table))
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const names: string[] = []
      if (!clause) {
        names.push('*')
      } else {
        if (clause.name) {
          names.push('default')
        }
        const bindings = clause.namedBindings
        if (bindings && ts.isNamespaceImport(bindings)) {
          names.push('*')
        } else if (bindings) {
          bindings.elements.forEach((element) => names.push((element.propertyName ?? element.name).text))
        }
      }
      addImport(node.moduleSpecifier.text, names)
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const names = clause && ts.isNamedExports(clause) ? clause.elements.map((element) => (element.propertyName ?? element.name).text) : ['*']
        addImport(node.moduleSpecifier.text, names)
      }
      if (clause && ts.isNamedExports(clause)) {
        clause.elements.forEach((element) => exports.add(element.name.text))
      }
    } else if (ts.isExportAssignment(node)) {
      exports.add('default')
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      const isDynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword
      if ((isRequire || isDynamic) && first && ts.isStringLiteralLike(first)) {
        addImport(first.text, ['*'])
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name)
      if (name && RESOLVER_ROOTS.includes(name) && ts.isObjectLiteralExpression(node.initializer)) {
        for (const property of node.initializer.properties) {
          const key = propertyName(property.name)
          if (key) {
            resolvers.add(key)
          }
        }
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      sql(node.text)
    } else if (ts.isTemplateExpression(node)) {
      sql([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' x '))
    }
    ts.forEachChild(node, visit)
  }
  for (const statement of sourceFile.statements) {
    if (!hasExport(statement)) {
      continue
    }
    if (hasDefault(statement)) {
      exports.add('default')
    } else if (ts.isVariableStatement(statement)) {
      statement.declarationList.declarations.forEach((declaration) => {
        if (ts.isIdentifier(declaration.name)) {
          exports.add(declaration.name.text)
        }
      })
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      exports.add(statement.name.text)
    }
  }
  ts.forEachChild(sourceFile, visit)

  return {
    imports: [...imports].map(([target, names]) => ({ target, names: [...names].sort() })).sort((a, b) => a.target.localeCompare(b.target)),
    exports: [...exports].sort(),
    resolvers: [...resolvers].sort(),
    tables: [...tables].sort(),
  }
}

const DDL = /\b(?:CREATE|ALTER|DROP)\s+(?:UNLOGGED\s+)?TABLE\b/i

/**
 * The string and template literals of a file that hold table DDL (`CREATE TABLE …` kept in code, as
 * SQLite apps and in-code migrations do), in source order. A template's `${…}` parts are left out.
 */
export function ddlStrings(file: string, source: string): string[] {
  if (!DDL.test(source)) {
    return []
  }
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    let text: string | undefined
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      text = node.text
    } else if (ts.isTemplateExpression(node)) {
      text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ')
    }
    if (text !== undefined && DDL.test(text)) {
      found.push(text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false))
  return found
}
