/**
 * Keeps the curated ontology honest: every reference resolves, and every anchor and path source
 * resolves in the code, the same way decision records are checked.
 *
 *   kimevo ontology check   check `.kimevo/ontology/`; exit non-zero on any problem
 */

import { hasSymbol } from '../decisions/anchors'
import { parseAnchor, type RepoReader } from '../decisions/records'
import { citationProblem } from '../rules/rules'
import { type Described, type Entity, type Lifecycle, type Ontology, RELATION_TYPES } from './model'

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/
/** Status fields, states and transitions use the code's own names (`paymentInitiated`, `no_show`), so any identifier. */
const CODE_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/
/** A state may also be a flag's value: `0` / `1`, `true` / `false`. */
const STATE_ID = /^([A-Za-z_][A-Za-z0-9_-]*|-?\d+|true|false)$/
const PATH_SOURCE = /^[^\s#]+\.[A-Za-z0-9]+(#.*)?$/

function anchorProblems(where: string, anchors: string[], repo: RepoReader): string[] {
  return anchors.flatMap((anchor) => {
    const { file, symbol } = parseAnchor(anchor)
    if (!repo.exists(file)) {
      return [`${where}: anchor ${anchor}: ${file} does not exist`]
    }
    return symbol !== undefined && !hasSymbol(file, repo.read(file), symbol)
      ? [`${where}: anchor ${anchor}: ${file} does not declare "${symbol}"`]
      : []
  })
}

function sourceProblems(where: string, sources: string[], repo: RepoReader): string[] {
  return sources
    .filter((source) => PATH_SOURCE.test(source))
    .flatMap((source) => {
      const problem = citationProblem(source, repo)
      return problem === undefined ? [] : [`${where}: source ${source}: ${problem}`]
    })
}

function onlyProblems(where: string, only: string[], variants: string[]): string[] {
  if (only.length === 0) {
    return []
  }
  if (variants.length === 0) {
    return [`${where}: only: ${only.join(', ')}, but no variants are declared (ontology.variants in config)`]
  }
  return only.filter((variant) => !variants.includes(variant)).map((variant) => `${where}: only: ${variant} is not one of ${variants.join(', ')}`)
}

function describedProblems(where: string, node: Described, repo: RepoReader, variants: string[]): string[] {
  const problems: string[] = []
  if (!ID.test(node.id)) {
    problems.push(`${where}: id "${node.id}" must be kebab-case`)
  }
  if (node.definition === '') {
    problems.push(`${where}: needs a definition`)
  }
  return [
    ...problems,
    ...anchorProblems(where, node.anchors, repo),
    ...sourceProblems(where, node.sources, repo),
    ...onlyProblems(where, node.only, variants),
  ]
}

function lifecycleProblems(where: string, lifecycle: Lifecycle, actorIds: Set<string>, repo: RepoReader, variants: string[]): string[] {
  const problems: string[] = []
  const at = `${where} ${lifecycle.field}`
  if (!CODE_ID.test(lifecycle.field)) {
    problems.push(`${where}: lifecycle field "${lifecycle.field}" must be an identifier, as the code names it`)
  }
  problems.push(...onlyProblems(at, lifecycle.only, variants))
  const stateIds = new Set<string>()
  const spellings = new Set<string>() // every state id and alias: one value, one state
  for (const state of lifecycle.states) {
    for (const alias of state.aliases) {
      if (!STATE_ID.test(alias)) {
        problems.push(`${at}: state ${state.id} alias "${alias}" must be an identifier, as the code spells it`)
      }
      if (state.ignoreCase && alias.toLowerCase() === state.id.toLowerCase()) {
        problems.push(`${at}: state ${state.id} alias ${alias} differs only in case, which ignoreCase already covers`)
      }
    }
    // With ignoreCase, spellings that differ only in case are the same value.
    const key = (spelling: string): string => (state.ignoreCase || lifecycle.ignoreCase ? spelling.toLowerCase() : spelling)
    for (const spelling of [state.id, ...state.aliases.filter((alias) => !(state.ignoreCase && alias.toLowerCase() === state.id.toLowerCase()))]) {
      // A repeated state id is reported below as listed twice.
      const isRepeatedId = spelling === state.id && stateIds.has(spelling)
      const known = spellings.has(key(spelling)) || spellings.has(spelling)
      if (known && !isRepeatedId) {
        problems.push(`${at}: ${spelling} names two states; a value belongs to one state, as its id or an alias`)
      }
      spellings.add(key(spelling))
    }
    if (!STATE_ID.test(state.id)) {
      problems.push(`${at}: state id "${state.id}" must be an identifier (or a flag's value), as the code names it`)
    }
    if (stateIds.has(state.id)) {
      problems.push(`${at}: state ${state.id} is listed twice`)
    }
    stateIds.add(state.id)
    problems.push(...anchorProblems(`${at} state ${state.id}`, state.anchors, repo), ...onlyProblems(`${at} state ${state.id}`, state.only, variants))
  }
  for (const initial of lifecycle.initial) {
    if (!stateIds.has(initial)) {
      problems.push(`${at}: initial state ${initial} is not one of its states`)
    }
  }
  // A transition id may repeat only as variants of one action: each copy has `only:`, and no two overlap.
  const copies = new Map<string, string[][]>()
  for (const transition of lifecycle.transitions) {
    const on = `${at} transition ${transition.id}`
    if (!CODE_ID.test(transition.id)) {
      problems.push(`${on}: id must be an identifier, as the code names it`)
    }
    const earlier = copies.get(transition.id) ?? []
    if (earlier.length > 0) {
      const overlaps = transition.only.length === 0 || earlier.some((only) => only.length === 0 || only.some((variant) => transition.only.includes(variant)))
      if (overlaps) {
        problems.push(`${on}: listed twice; copies of one transition need \`only:\` variants that do not overlap`)
      }
    }
    copies.set(transition.id, [...earlier, transition.only])
    if (transition.to.length === 0) {
      problems.push(`${on}: needs "to" states`)
    }
    for (const state of [...transition.from, ...transition.to]) {
      if (!stateIds.has(state)) {
        problems.push(`${on}: state ${state} is not one of ${lifecycle.field}'s states`)
      }
    }
    for (const actor of transition.actors) {
      if (!actorIds.has(actor)) {
        problems.push(`${on}: actor ${actor} is not in actors.yaml`)
      }
    }
    if (transition.anchors.length === 0) {
      problems.push(`${on}: needs at least one anchor: the code that enforces it`)
    }
    problems.push(
      ...anchorProblems(on, transition.anchors, repo),
      ...sourceProblems(on, transition.sources, repo),
      ...onlyProblems(on, transition.only, variants)
    )
  }
  return problems
}

function entityProblems(entity: Entity, ontology: Ontology, repo: RepoReader, variants: string[]): string[] {
  const where = `entity ${entity.id}`
  const problems = describedProblems(where, entity, repo, variants)
  if (entity.anchors.length === 0) {
    problems.push(`${where}: needs at least one anchor: the code it lives in`)
  }
  if (entity.mixesLifecycleForms) {
    problems.push(`${where}: use either \`lifecycles:\` or the top-level states/initial/transitions, not both`)
  }
  const targets = new Set([...ontology.entities, ...ontology.integrations].map((node) => node.id))
  for (const relation of entity.relations) {
    if (!(RELATION_TYPES as readonly string[]).includes(relation.type)) {
      problems.push(`${where}: relation type "${relation.type}" is not one of ${RELATION_TYPES.join(', ')}`)
    }
    if (!targets.has(relation.target)) {
      problems.push(`${where}: relation ${relation.type} ${relation.target}: no entity or integration "${relation.target}"`)
    }
  }
  const fields = new Set<string>()
  for (const lifecycle of entity.lifecycles) {
    if (fields.has(lifecycle.field)) {
      problems.push(`${where}: lifecycle ${lifecycle.field} is described twice`)
    }
    fields.add(lifecycle.field)
    problems.push(...lifecycleProblems(where, lifecycle, new Set(ontology.actors.map((actor) => actor.id)), repo, variants))
  }
  return problems
}

/** Every problem with the ontology; empty when it holds. Ids are unique within each kind. */
export function checkOntology(ontology: Ontology, repo: RepoReader, variants: string[] = []): string[] {
  const problems = [...ontology.problems]
  const kinds: [string, Described[]][] = [['entity', ontology.entities], ['actor', ontology.actors], ['integration', ontology.integrations]]
  for (const [kind, nodes] of kinds) {
    const seen = new Set<string>()
    for (const node of nodes) {
      if (seen.has(node.id)) {
        problems.push(`${kind} ${node.id}: id used twice`)
      }
      seen.add(node.id)
    }
  }
  const entityIds = new Set(ontology.entities.map((entity) => entity.id))
  for (const integration of ontology.integrations.filter((each) => entityIds.has(each.id))) {
    problems.push(`integration ${integration.id}: an entity has the same id, so relations to it are ambiguous`)
  }
  for (const actor of ontology.actors) {
    problems.push(...describedProblems(`actor ${actor.id}`, actor, repo, variants))
  }
  for (const integration of ontology.integrations) {
    problems.push(...describedProblems(`integration ${integration.id}`, integration, repo, variants))
  }
  for (const entity of ontology.entities) {
    problems.push(...entityProblems(entity, ontology, repo, variants))
  }
  return problems
}
