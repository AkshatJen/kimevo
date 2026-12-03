/**
 * What the structural graph adds to `kimevo q`: where an ontology node lives (packages and folders of
 * its code, and the API operations implemented there), and answers for terms that are a table or an
 * API operation rather than a domain term.
 */

import path from 'node:path'

import { parseAnchor } from '../decisions/records'
import { type Described, type Entity, type Ontology, transitionsOf } from '../ontology/model'
import type { Structure } from './structure'

export type Placement = { livesIn: string[]; operations: string[] }

/** The packages/folders a node's code is in, and the operations implemented in that code. */
export function placement(node: Described, structure: Structure): Placement {
  const entity = node as Partial<Entity>
  const files = [
    ...new Set(
      [...node.anchors, ...(entity.lifecycles ? transitionsOf(entity as Entity) : []).flatMap((transition) => transition.anchors)].map((anchor) => parseAnchor(anchor).file)
    ),
  ]
  const livesIn = files.map((file) => {
    const pkg = structure.files[file]?.package
    const dir = path.posix.dirname(file)
    return pkg ? `${pkg} (${dir})` : dir
  })
  const operations = files.flatMap((file) => structure.files[file]?.resolvers ?? [])
  return { livesIn: [...new Set(livesIn)], operations: [...new Set(operations)].sort() }
}

export type TableAnswer = { kind: 'table'; name: string; columns: string[]; source: string; usedBy: string[]; entities: string[] }
export type OperationAnswer = { kind: 'operation'; name: string; operationKind: string; source: string; implementedIn: string[]; entities: string[] }

/** A table or API operation named `term`, when the ontology has no such term. */
export function lookupStructure(structure: Structure, ontology: Ontology, term: string): (TableAnswer | OperationAnswer)[] {
  const wanted = term.trim().toLowerCase()
  const answers: (TableAnswer | OperationAnswer)[] = []
  const filesWith = (has: (file: string) => boolean): string[] => Object.keys(structure.files).filter(has).sort()
  const entitiesAt = (files: string[]): string[] =>
    ontology.entities
      .filter((entity) => [...entity.anchors, ...transitionsOf(entity).flatMap((t) => t.anchors)].some((anchor) => files.includes(parseAnchor(anchor).file)))
      .map((entity) => entity.id)
  for (const table of structure.tables.filter((each) => each.name === wanted)) {
    answers.push({
      kind: 'table',
      name: table.name,
      columns: table.columns,
      source: table.source,
      usedBy: filesWith((file) => structure.files[file]?.tables.includes(table.name) ?? false),
      entities: ontology.entities.filter((entity) => entity.storedIn.includes(table.name)).map((entity) => entity.id),
    })
  }
  for (const operation of structure.operations.filter((each) => each.name.toLowerCase() === wanted)) {
    const implementedIn = filesWith((file) => structure.files[file]?.resolvers.includes(operation.name) ?? false)
    answers.push({
      kind: 'operation',
      name: operation.name,
      operationKind: operation.kind,
      source: operation.source,
      implementedIn,
      entities: entitiesAt(implementedIn),
    })
  }
  return answers
}

/** Table and operation names that contain `term`, for suggestions. */
export function suggestStructure(structure: Structure, term: string): string[] {
  const wanted = term.trim().toLowerCase()
  if (wanted.length < 3) {
    return []
  }
  return [...structure.tables.map((table) => table.name), ...structure.operations.map((operation) => operation.name)].filter((name) =>
    name.toLowerCase().includes(wanted)
  )
}

export function renderStructureAnswer(answer: TableAnswer | OperationAnswer): string {
  const lines: string[] = []
  const row = (label: string, values: string[]): void => {
    if (values.length > 0) {
      lines.push(`${label}: ${values.join(', ')}`)
    }
  }
  if (answer.kind === 'table') {
    lines.push(`Table: ${answer.name} (from ${answer.source})`)
    row('Columns', answer.columns)
    row('Entities stored in it', answer.entities)
    row('Code that names it in SQL', answer.usedBy)
  } else {
    lines.push(`API operation: ${answer.operationKind} ${answer.name} (from ${answer.source})`)
    row('Implemented in', answer.implementedIn)
    row('Entities anchored there', answer.entities)
  }
  return lines.join('\n')
}
