/**
 * `kimevo impact <file | path#symbol> … [--json]` and `kimevo impact --changed`: what a change reaches.
 *
 * - tests: every test that reaches the changed code through imports (what to re-run);
 * - dependents: direct importers listed, transitive ones counted by package;
 * - the API operations, tables, ontology entries and decision records the changed files are about.
 *
 * With `#symbol`, only importers that import that symbol by name (or the whole module) count.
 */

import type { Kimevo } from '../config'
import { readRecords } from '../decisions/check'
import { listOf, parseAnchor } from '../decisions/records'
import { changedFiles } from '../git'
import { touchedOntologyLines } from '../ontology/command'
import { loadStructure, type Structure } from './structure'

export type Impact = {
  inputs: string[]
  unknown: string[]
  operations: { name: string; kind: string; file: string }[]
  tables: { name: string; file: string }[]
  ontology: string[]
  decisions: { file: string; title: string }[]
  dependents: string[]
  transitiveByPackage: Record<string, number>
  tests: string[]
}

type Importer = { from: string; names: string[] }

export function importersIndex(structure: Structure): Map<string, Importer[]> {
  const index = new Map<string, Importer[]>()
  for (const [from, node] of Object.entries(structure.files)) {
    for (const edge of node.imports) {
      index.set(edge.target, [...(index.get(edge.target) ?? []), { from, names: edge.names }])
    }
  }
  return index
}

/** Files that import any of `files` (first hop filtered by `symbol`), then everything that imports those. */
export function reach(
  index: Map<string, Importer[]>,
  files: string[],
  symbol?: string
): { direct: Set<string>; all: Set<string> } {
  const direct = new Set<string>()
  for (const file of files) {
    for (const importer of index.get(file) ?? []) {
      if (symbol === undefined || importer.names.includes(symbol) || importer.names.includes('*')) {
        direct.add(importer.from)
      }
    }
  }
  const all = new Set(direct)
  const queue = [...direct]
  while (queue.length > 0) {
    const file = queue.pop() as string
    for (const importer of index.get(file) ?? []) {
      if (!all.has(importer.from) && !files.includes(importer.from)) {
        all.add(importer.from)
        queue.push(importer.from)
      }
    }
  }
  return { direct, all }
}

export function impactOf(kimevo: Kimevo, targets: string[], structure: Structure = loadStructure(kimevo)): Impact {
  const parsed = targets.map((target) => parseAnchor(target))
  const files = [...new Set(parsed.map((each) => each.file))]
  const known = files.filter((file) => structure.files[file] !== undefined)
  const symbol = parsed.length === 1 ? parsed[0]?.symbol : undefined
  const index = importersIndex(structure)
  const { direct, all } = reach(index, known, symbol)
  const operationsByName = new Map(structure.operations.map((operation) => [operation.name, operation]))
  const transitiveByPackage: Record<string, number> = {}
  for (const file of all) {
    if (!direct.has(file)) {
      const name = structure.files[file]?.package ?? '(root)'
      transitiveByPackage[name] = (transitiveByPackage[name] ?? 0) + 1
    }
  }
  const changed = new Set(files)
  return {
    inputs: targets,
    unknown: files.filter((file) => !known.includes(file)),
    operations: known.flatMap((file) =>
      (structure.files[file]?.resolvers ?? []).map((name) => ({ name, kind: operationsByName.get(name)?.kind ?? 'unknown', file }))
    ),
    tables: known.flatMap((file) => (structure.files[file]?.tables ?? []).map((name) => ({ name, file }))),
    ontology: touchedOntologyLines(kimevo, files),
    decisions: readRecords(kimevo)
      .filter((record) => record.fields.status !== 'superseded')
      .filter((record) => listOf(record.fields.anchors).some((anchor) => changed.has(parseAnchor(anchor).file)))
      .map((record) => ({ file: record.file, title: record.title })),
    dependents: [...direct].filter((file) => !structure.files[file]?.isTest).sort(),
    transitiveByPackage,
    tests: [...new Set([...known.filter((file) => structure.files[file]?.isTest), ...[...all].filter((file) => structure.files[file]?.isTest)])].sort(),
  }
}

const MAX_LISTED = 25

function listed(lines: string[], items: string[]): void {
  lines.push(...items.slice(0, MAX_LISTED).map((item) => `  ${item}`))
  if (items.length > MAX_LISTED) {
    lines.push(`  … and ${items.length - MAX_LISTED} more (--json lists all)`)
  }
}

export function renderImpact(impact: Impact): string {
  const lines = [`Impact of ${impact.inputs.length === 1 ? impact.inputs[0] : `${impact.inputs.length} changed files`}:`]
  if (impact.unknown.length > 0) {
    lines.push(`Not in the code graph (not a code file, or skipped as generated): ${impact.unknown.join(', ')}`)
  }
  const section = (title: string, items: string[]): void => {
    if (items.length > 0) {
      lines.push(`${title} (${items.length}):`)
      listed(lines, items)
    }
  }
  section('API operations', impact.operations.map((op) => `${op.kind} ${op.name}  (${op.file})`))
  section('Tables', [...new Set(impact.tables.map((table) => table.name))])
  section('Ontology', impact.ontology.map((line) => line.replace(/^- /, '')))
  section('Decisions', impact.decisions.map((decision) => `${decision.file}: ${decision.title}`))
  section('Tests that reach it', impact.tests)
  section('Direct dependents', impact.dependents)
  const transitive = Object.entries(impact.transitiveByPackage).sort((a, b) => b[1] - a[1])
  if (transitive.length > 0) {
    lines.push(`Further dependents by package: ${transitive.map(([name, count]) => `${name} ${count}`).join(', ')}`)
  }
  return lines.join('\n')
}

/** `kimevo impact`; returns the exit code. */
export function impactCommand(kimevo: Kimevo, args: string[]): number {
  const isJson = args.includes('--json')
  const isChanged = args.includes('--changed')
  const code = new RegExp(kimevo.config.codeFiles)
  const targets = isChanged
    ? changedFiles(kimevo.repoRoot, kimevo.config.baseRefs).filter((file) => code.test(file))
    : args.filter((arg) => !arg.startsWith('--'))
  if (targets.length === 0) {
    console.error(isChanged ? 'kimevo impact --changed: this branch changes no code files' : 'kimevo impact: name a file or path#symbol, or use --changed')
    return 1
  }
  const impact = impactOf(kimevo, targets)
  console.log(isJson ? JSON.stringify(impact, null, 2) : renderImpact(impact))
  return 0
}
