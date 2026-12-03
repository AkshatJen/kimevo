/**
 * The structural graph: what the code itself says, extracted automatically. Files (with their
 * workspace package, imports, exports, resolved API operations and the tables their SQL names),
 * tables and their columns, API operations, and which files are tests.
 *
 * It is a cache, per checkout, in the checkout's git dir (`kimevo-graph.json`): never committed, and
 * rebuilt by any query when the code has changed since it was built.
 *
 *   kimevo graph build   rebuild it now, and print what it holds
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo } from '../config'
import { declaredSymbols } from '../decisions/anchors'
import { git } from '../git'
import { graphqlOperations, openapiOperations, type Operation } from './api'
import { matcher } from './glob'
import { routeOperations } from './routes'
import { applySql, type Table } from './sql'
import { CODE, createResolver, ddlStrings, type FileFacts, fileFacts } from './typescript'

/** Bump when the shape or the extraction changes, so old caches are rebuilt. */
const STRUCTURE_VERSION = 3
const CACHE_FILE = 'kimevo-graph.json'

/** Folders whose files are vendored, built or generated: not part of the code's structure. */
const SKIPPED = /(^|\/)(node_modules|dist|build|out|coverage|generated|\.next|\.turbo|cdk\.out|\.kimevo)\//

export type FileNode = FileFacts & { package?: string; isTest: boolean }

export type Structure = {
  version: number
  fingerprint: string
  packages: { name: string; dir: string }[]
  files: Record<string, FileNode>
  tables: Table[]
  operations: Operation[]
}

function repoFiles(root: string): string[] {
  const tracked = git(root, ['ls-files', '-z']).split('\0')
  const untracked = git(root, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0')
  return [...new Set([...tracked, ...untracked])]
    .filter((file) => file !== '' && !SKIPPED.test(file) && existsSync(path.join(root, file)))
    .sort()
}

/** Changes whenever the code (or Kimevo's graph settings) could have changed. */
export function fingerprint(kimevo: Kimevo): string {
  const root = kimevo.repoRoot
  const hash = createHash('sha1').update(`${STRUCTURE_VERSION}\n${JSON.stringify(kimevo.config.graph)}\n${JSON.stringify(kimevo.config.codeFiles)}\n`)
  try {
    hash.update(git(root, ['rev-parse', 'HEAD']))
  } catch {
    hash.update('no-head')
  }
  const status = git(root, ['status', '--porcelain', '-uall'])
  hash.update(status)
  for (const line of status.split('\n')) {
    const file = line.slice(3).split(' -> ').pop()?.trim()
    if (file) {
      try {
        const stat = statSync(path.join(root, file))
        hash.update(`${file}:${stat.size}:${stat.mtimeMs}\n`)
      } catch {
        hash.update(`${file}:gone\n`)
      }
    }
  }
  return hash.digest('hex')
}

/** The SQL files tables come from: `graph.sql` globs, else a tracked `schema.sql`, else every .sql file in name order. */
export function sqlFiles(files: string[], globs: string[]): string[] {
  const sql = files.filter((file) => file.endsWith('.sql'))
  if (globs.length > 0) {
    const isWanted = matcher(globs)
    return sql.filter(isWanted)
  }
  const schemas = sql.filter((file) => path.basename(file) === 'schema.sql')
  const chosen = schemas.length > 0 ? schemas : sql
  return [...chosen].sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b))
}

function packagesOf(root: string, files: string[]): { name: string; dir: string }[] {
  return files
    .filter((file) => path.basename(file) === 'package.json')
    .flatMap((file) => {
      try {
        const name = (JSON.parse(readFileSync(path.join(root, file), 'utf8')) as { name?: string }).name
        return name ? [{ name, dir: path.dirname(file) === '.' ? '' : path.dirname(file) }] : []
      } catch {
        return []
      }
    })
    .sort((a, b) => b.dir.length - a.dir.length)
}

function dependsOn(root: string, manifestFile: string, name: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(path.join(root, manifestFile), 'utf8')) as Record<string, Record<string, string> | undefined>
    return ['dependencies', 'devDependencies', 'peerDependencies'].some((field) => manifest[field]?.[name] !== undefined)
  } catch {
    return false
  }
}

export function packageOf(packages: { name: string; dir: string }[], file: string): string | undefined {
  return packages.find((each) => each.dir === '' || file.startsWith(`${each.dir}/`))?.name
}

export function buildStructure(kimevo: Kimevo): Structure {
  const root = kimevo.repoRoot
  const files = repoFiles(root)
  const read = (file: string): string => readFileSync(path.join(root, file), 'utf8')

  const isTest = matcher(kimevo.config.graph.tests)
  const codeFiles = files.filter((each) => CODE.test(each) && !each.endsWith('.d.ts'))
  const sources = new Map(codeFiles.map((file) => [file, read(file)]))

  // Tables: SQL files first, then DDL kept in code strings (outside tests), each in path order.
  const tables = new Map<string, Table>()
  for (const file of sqlFiles(files, kimevo.config.graph.sql)) {
    applySql(tables, read(file), file)
  }
  for (const file of codeFiles.filter((each) => !isTest(each))) {
    for (const ddl of ddlStrings(file, sources.get(file) ?? '')) {
      applySql(tables, ddl, file, { drops: false })
    }
  }
  const known = new Set(tables.keys())

  const operations: Operation[] = []
  for (const file of files) {
    if (/\.(graphql|gql)$/.test(file)) {
      operations.push(...graphqlOperations(read(file), file))
    } else if (/\.(ya?ml|json)$/.test(file) && !file.endsWith('package.json')) {
      const head = read(file).slice(0, 2000)
      if (/^\s*"?(openapi|swagger)"?\s*:/m.test(head)) {
        operations.push(...openapiOperations(read(file), file))
      }
    }
  }

  const packages = packagesOf(root, files)
  const usesNext = files.filter((file) => path.basename(file) === 'package.json').some((file) => dependsOn(root, file, 'next'))
  const resolve = createResolver(root)
  const nodes: Record<string, FileNode> = {}
  const factsByFile = new Map(codeFiles.map((file) => [file, fileFacts(file, sources.get(file) ?? '', resolve, known)]))
  // File-based routes (Next.js) are operations their own file implements.
  if (usesNext) {
    for (const file of codeFiles.filter((each) => !isTest(each))) {
      const routes = routeOperations(file, factsByFile.get(file)?.exports ?? [])
      operations.push(...routes)
      const own = factsByFile.get(file)
      if (own && routes.length > 0) {
        own.resolvers = routes.map((route) => route.name)
      }
    }
  }
  const operationNames = new Set(operations.map((operation) => operation.name))
  for (const file of codeFiles) {
    const source = sources.get(file) ?? ''
    const facts = factsByFile.get(file)!
    const test = isTest(file)
    // Resolvers wired indirectly (a map spread into `Mutation`) are found by name: a non-test file
    // that declares a function, variable or key named like an operation implements it.
    if (!test && operationNames.size > 0) {
      const named = [...declaredSymbols(file, source)].filter((name) => operationNames.has(name))
      facts.resolvers = [...new Set([...facts.resolvers, ...named])].sort()
    }
    nodes[file] = { ...facts, package: packageOf(packages, file), isTest: test }
  }
  return {
    version: STRUCTURE_VERSION,
    fingerprint: fingerprint(kimevo),
    packages,
    files: nodes,
    tables: [...tables.values()].sort((a, b) => a.name.localeCompare(b.name)),
    operations,
  }
}

function cachePath(kimevo: Kimevo): string {
  return path.join(kimevo.stateDir, CACHE_FILE)
}

/** The structure, from the cache when the code has not changed since it was built, else rebuilt. */
export function loadStructure(kimevo: Kimevo, options: { force?: boolean } = {}): Structure {
  const file = cachePath(kimevo)
  if (!options.force && existsSync(file)) {
    try {
      const cached = JSON.parse(readFileSync(file, 'utf8')) as Structure
      if (cached.version === STRUCTURE_VERSION && cached.fingerprint === fingerprint(kimevo)) {
        return cached
      }
    } catch {
      // A broken cache is rebuilt.
    }
  }
  const structure = buildStructure(kimevo)
  writeFileSync(file, JSON.stringify(structure))
  return structure
}

/** `kimevo graph build`; returns the exit code. */
export function graphCommand(kimevo: Kimevo, sub: string | undefined): number {
  if (sub !== 'build') {
    console.error('kimevo graph: use "build"')
    return 1
  }
  const started = Date.now()
  const structure = loadStructure(kimevo, { force: true })
  const files = Object.values(structure.files)
  const edges = files.reduce((sum, node) => sum + node.imports.length, 0)
  console.log(`graph built in ${((Date.now() - started) / 1000).toFixed(1)}s (${cachePath(kimevo)}):`)
  console.log(`  ${files.length} code files (${files.filter((node) => node.isTest).length} tests), ${edges} imports, ${structure.packages.length} packages`)
  console.log(`  ${structure.tables.length} tables, ${structure.operations.length} API operations`)
  console.log(`  ${files.filter((node) => node.resolvers.length > 0).length} files resolve API operations; ${files.filter((node) => node.tables.length > 0).length} files name tables in SQL`)
  return 0
}
