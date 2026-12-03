/**
 *   kimevo q <term> [--json]   what a domain term means, and what Kimevo knows about it
 *   kimevo ontology check      check `.kimevo/ontology/` against the code
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo } from '../config'
import { diskReader, readRecords } from '../decisions/check'
import { parseAnchor } from '../decisions/records'
import { lookupStructure, placement, renderStructureAnswer, suggestStructure } from '../graph/lookup'
import { loadStructure } from '../graph/structure'
import { MARKDOWN, readSection } from '../init/sections'
import { checkOntology } from './check'
import { type Described, emptyListFiles, type Entity, loadOntology, loadOntologyAt, ONTOLOGY_DIR, ONTOLOGY_DRAFTS, type Ontology, statesOf, transitionsOf } from './model'
import { answer, find, glossary, renderText, suggest } from './query'

export function ontologyOf(kimevo: Kimevo): Ontology {
  return loadOntology(kimevo.kimevoDir)
}

/** Problems with the ontology, the glossary cap included. */
export function ontologyProblems(kimevo: Kimevo, ontology: Ontology = ontologyOf(kimevo)): string[] {
  const problems = checkOntology(ontology, diskReader(kimevo.repoRoot), kimevo.config.ontology.variants)
  // `stored_in` names tables, which the code graph knows once the repo has SQL to read them from.
  if (ontology.entities.some((entity) => entity.storedIn.length > 0)) {
    const tables = new Set(loadStructure(kimevo).tables.map((table) => table.name))
    if (tables.size > 0) {
      for (const entity of ontology.entities) {
        for (const table of entity.storedIn.filter((each) => !tables.has(each.toLowerCase()))) {
          problems.push(`entity ${entity.id}: stored_in ${table}: no such table in the repo's SQL`)
        }
      }
    }
  }
  const lines = glossary(ontology).split('\n').length
  if (lines > kimevo.config.ontology.maxGlossaryLines) {
    problems.push(
      `the glossary inlined into .kimevo/AGENTS.md would be ${lines} lines, past the cap of ${kimevo.config.ontology.maxGlossaryLines} (ontology.maxGlossaryLines); shorten definitions`
    )
  }
  return problems
}

/** Whether `.kimevo/AGENTS.md` carries the current rules and glossary. */
export function instructionsCurrent(kimevo: Kimevo): boolean {
  const file = path.join(kimevo.kimevoDir, 'AGENTS.md')
  if (!existsSync(file)) {
    return true // not set up by init: nothing to keep current
  }
  const section = readSection(readFileSync(file, 'utf8'), MARKDOWN)
  return section === undefined || section.includes(glossary(ontologyOf(kimevo)))
}

export function checkCommand(kimevo: Kimevo): number {
  const ontology = ontologyOf(kimevo)
  const problems = ontologyProblems(kimevo, ontology)
  if (!instructionsCurrent(kimevo)) {
    console.warn('warning: the glossary in .kimevo/AGENTS.md is out of date; run `kimevo init` to refresh it')
  }
  for (const name of emptyListFiles(path.join(kimevo.kimevoDir, ONTOLOGY_DIR))) {
    console.warn(`warning: .kimevo/${ONTOLOGY_DIR}/${name} is empty; delete it`)
  }
  if (problems.length > 0) {
    console.error(`${problems.length} problem(s) in .kimevo/ontology:`)
    for (const problem of problems) {
      console.error(`- ${problem}`)
    }
    return 1
  }
  const { entities, actors, integrations } = ontology
  console.log(`ontology checked: ${entities.length} entities, ${actors.length} actors, ${integrations.length} integrations; references and anchors all resolve.`)
  return 0
}

/** The live ontology with the drafts added, and the drafted nodes, so answers can say which are drafts. */
function withDrafts(kimevo: Kimevo): { ontology: Ontology; drafted: Set<Described> } {
  const live = ontologyOf(kimevo)
  const drafts = loadOntologyAt(path.join(kimevo.kimevoDir, ONTOLOGY_DIR, ONTOLOGY_DRAFTS), kimevo.repoRoot)
  return {
    ontology: {
      entities: [...live.entities, ...drafts.entities],
      actors: [...live.actors, ...drafts.actors],
      integrations: [...live.integrations, ...drafts.integrations],
      problems: [...live.problems, ...drafts.problems],
    },
    drafted: new Set<Described>([...drafts.entities, ...drafts.actors, ...drafts.integrations]),
  }
}

/** `kimevo q <term> [--json] [--drafts]`: `--drafts` also searches unreviewed drafts, marked as such. */
export function queryCommand(kimevo: Kimevo, args: string[]): number {
  const isJson = args.includes('--json')
  const withDraftsToo = args.includes('--drafts')
  const term = args.filter((arg) => arg !== '--json' && arg !== '--drafts').join(' ').trim()
  if (term === '') {
    console.error('kimevo q: name a term, e.g. kimevo q appointment')
    return 1
  }
  const { ontology, drafted } = withDraftsToo ? withDrafts(kimevo) : { ontology: ontologyOf(kimevo), drafted: new Set<Described>() }
  const structure = loadStructure(kimevo)
  const matches = find(ontology, term)
  if (matches.length === 0) {
    // Not a domain term: maybe a table or an API operation.
    const found = lookupStructure(structure, ontology, term)
    if (found.length > 0) {
      console.log(isJson ? JSON.stringify({ term, matches: found }, null, 2) : found.map(renderStructureAnswer).join('\n\n'))
      return 0
    }
    const suggestions = [...new Set([...suggest(ontology, term), ...suggestStructure(structure, term)])].sort()
    if (isJson) {
      console.log(JSON.stringify({ term, matches: [], suggestions }, null, 2))
    } else {
      console.log(`No entity, actor, integration, table or API operation matches "${term}".${suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : ''}`)
    }
    return 1
  }
  const records = readRecords(kimevo)
  const answers = matches.map((match) => ({
    ...answer(match, ontology, term, records),
    ...placement(match.node, structure),
    draft: drafted.has(match.node),
  }))
  const text = (each: (typeof answers)[number]): string =>
    [
      ...(each.draft ? ['[draft: not reviewed yet; agents do not rely on it]'] : []),
      renderText(each),
      ...(each.livesIn.length > 0 ? [`Lives in: ${each.livesIn.join(', ')}`] : []),
      ...(each.operations.length > 0 ? [`API operations in its code: ${each.operations.join(', ')}`] : []),
    ].join('\n')
  console.log(isJson ? JSON.stringify({ term, matches: answers }, null, 2) : answers.map(text).join('\n\n'))
  return 0
}

/** `kimevo ontology <check>`; returns the exit code. */
export function ontologyCommand(kimevo: Kimevo, sub: string | undefined): number {
  if (sub === 'check') {
    return checkCommand(kimevo)
  }
  console.error('kimevo ontology: use "check" (and `kimevo q <term>` to query)')
  return 1
}

/** Nodes anchored to one of `files`, as `- <file>: <Kind> <name> (<where>)` lines for the hooks. */
export function touchedOntologyLines(kimevo: Kimevo, files: string[]): string[] {
  const changed = new Set(files)
  const ontology = ontologyOf(kimevo)
  const lines: string[] = []
  const hit = (anchors: string[]): string[] => [...new Set(anchors.map((anchor) => parseAnchor(anchor).file))].filter((file) => changed.has(file))
  // One line per node: the changed files, and the states and transitions anchored there, by lifecycle.
  const note = (kind: string, node: Described, files: string[], parts: string[] = []): void => {
    if (files.length > 0) {
      lines.push(`- ${[...new Set(files)].sort().join(', ')}: ${kind} ${node.name}${parts.length > 0 ? ` (${parts.join('; ')})` : ''}`)
    }
  }
  for (const entity of ontology.entities as Entity[]) {
    const files = hit(entity.anchors)
    const parts: string[] = []
    for (const lifecycle of entity.lifecycles) {
      const states = lifecycle.states.filter((state) => hit(state.anchors).length > 0)
      const transitions = lifecycle.transitions.filter((transition) => hit(transition.anchors).length > 0)
      files.push(...states.flatMap((state) => hit(state.anchors)), ...transitions.flatMap((transition) => hit(transition.anchors)))
      if (states.length > 0) {
        parts.push(`${lifecycle.field} ${states.map((state) => state.id).join(', ')}`)
      }
      if (transitions.length > 0) {
        parts.push(`${lifecycle.field} transitions ${[...new Set(transitions.map((transition) => transition.id))].join(', ')}`)
      }
    }
    note('entity', entity, files, parts)
  }
  for (const integration of ontology.integrations) {
    note('integration', integration, hit(integration.anchors))
  }
  for (const actor of ontology.actors) {
    note('actor', actor, hit(actor.anchors))
  }
  return [...new Set(lines)]
}
