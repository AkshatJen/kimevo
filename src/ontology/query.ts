/**
 * `kimevo q <term> [--json]`: what a domain term means, and everything Kimevo knows about it: its
 * definition and terms, the code and tables it lives in, its relations, its lifecycle (states,
 * transitions and who may trigger them), and the decision records about the same code.
 */

import type { DecisionRecord } from '../decisions/records'
import { listOf, parseAnchor } from '../decisions/records'
import { type Described, type Entity, type Lifecycle, type Ontology, statesOf, transitionsOf } from './model'

export type Kind = 'entity' | 'actor' | 'integration'
export type Match = { kind: Kind; node: Described; via: 'id' | 'name' | 'alias' | 'avoid' | 'state' | 'transition' }

export type Answer = {
  kind: Kind
  id: string
  name: string
  definition: string
  via: Match['via']
  term: string
  aliases: string[]
  avoid: string[]
  sources: string[]
  anchors: string[]
  tables: string[]
  relations: { type: string; target: string; targetKind: Kind | 'unknown' }[]
  referencedBy: { type: string; entity: string }[]
  /** The variants it exists in; empty means all. */
  only: string[]
  lifecycles: Lifecycle[]
  /** For an actor: the transitions it may trigger. */
  mayTrigger: { entity: string; field: string; transition: string; from: string[]; to: string[]; only: string[] }[]
  /** For an integration: the entities that use it. */
  usedBy: string[]
  decisions: { file: string; title: string }[]
}

const norm = (value: string): string => value.trim().toLowerCase()

function nodes(ontology: Ontology): { kind: Kind; node: Described }[] {
  return [
    ...ontology.entities.map((node) => ({ kind: 'entity' as const, node })),
    ...ontology.actors.map((node) => ({ kind: 'actor' as const, node })),
    ...ontology.integrations.map((node) => ({ kind: 'integration' as const, node })),
  ]
}

/** The nodes `term` names: by id, name, alias, a term to avoid, or one of an entity's states or transitions. */
export function find(ontology: Ontology, term: string): Match[] {
  const wanted = norm(term)
  const matches: Match[] = []
  for (const { kind, node } of nodes(ontology)) {
    if (norm(node.id) === wanted) {
      matches.push({ kind, node, via: 'id' })
    } else if (norm(node.name) === wanted) {
      matches.push({ kind, node, via: 'name' })
    } else if (node.aliases.some((alias) => norm(alias) === wanted)) {
      matches.push({ kind, node, via: 'alias' })
    } else if (node.avoid.some((avoided) => norm(avoided) === wanted)) {
      matches.push({ kind, node, via: 'avoid' })
    }
  }
  if (matches.length === 0) {
    for (const entity of ontology.entities) {
      if (statesOf(entity).some((state) => [state.id, ...state.aliases].some((spelling) => norm(spelling) === wanted))) {
        matches.push({ kind: 'entity', node: entity, via: 'state' })
      } else if (transitionsOf(entity).some((transition) => norm(transition.id) === wanted)) {
        matches.push({ kind: 'entity', node: entity, via: 'transition' })
      }
    }
  }
  return matches
}

/** Ids, names and aliases that contain `term`: suggestions when nothing matches exactly. */
export function suggest(ontology: Ontology, term: string): string[] {
  const wanted = norm(term)
  if (wanted.length < 3) {
    return []
  }
  const all = nodes(ontology).flatMap(({ node }) => [node.id, node.name, ...node.aliases])
  return [...new Set(all.filter((each) => norm(each).includes(wanted)))].sort()
}

/** Every file the node's anchors name, its states' and transitions' included. */
function anchoredFiles(node: Described): Set<string> {
  const entity = node as Partial<Entity>
  const anchors = [
    ...node.anchors,
    ...(entity.lifecycles ? statesOf(entity as Entity).flatMap((state) => state.anchors) : []),
    ...(entity.lifecycles ? transitionsOf(entity as Entity).flatMap((transition) => transition.anchors) : []),
  ]
  return new Set(anchors.map((anchor) => parseAnchor(anchor).file))
}

export function answer(match: Match, ontology: Ontology, term: string, records: DecisionRecord[]): Answer {
  const { kind, node } = match
  const entityIds = new Set(ontology.entities.map((entity) => entity.id))
  const integrationIds = new Set(ontology.integrations.map((integration) => integration.id))
  const entity = kind === 'entity' ? (node as Entity) : undefined
  const files = anchoredFiles(node)
  return {
    kind,
    id: node.id,
    name: node.name,
    definition: node.definition,
    via: match.via,
    term,
    aliases: node.aliases,
    avoid: node.avoid,
    sources: node.sources,
    anchors: node.anchors,
    tables: entity?.storedIn ?? [],
    relations: (entity?.relations ?? []).map((relation) => ({
      ...relation,
      targetKind: entityIds.has(relation.target) ? 'entity' : integrationIds.has(relation.target) ? 'integration' : 'unknown',
    })),
    referencedBy: ontology.entities.flatMap((other) =>
      other.relations.filter((relation) => relation.target === node.id).map((relation) => ({ type: relation.type, entity: other.id }))
    ),
    only: node.only,
    lifecycles: entity?.lifecycles.filter((each) => each.states.length > 0 || each.transitions.length > 0) ?? [],
    mayTrigger:
      kind === 'actor'
        ? ontology.entities.flatMap((each) =>
            transitionsOf(each)
              .filter((transition) => transition.actors.includes(node.id))
              .map((transition) => ({
                entity: each.id,
                field: transition.field,
                transition: transition.id,
                from: transition.from,
                to: transition.to,
                only: transition.only,
              }))
          )
        : [],
    usedBy:
      kind === 'integration'
        ? ontology.entities.filter((each) => each.relations.some((relation) => relation.target === node.id)).map((each) => each.id)
        : [],
    decisions: records
      .filter((record) => record.fields.status !== 'superseded')
      .filter((record) => listOf(record.fields.anchors).some((anchor) => files.has(parseAnchor(anchor).file)))
      .map((record) => ({ file: record.file, title: record.title })),
  }
}

const onlyTag = (only: string[]): string => (only.length > 0 ? `  (only ${only.join(', ')})` : '')
/** A transition with no `from` creates the record. */
const fromText = (from: string[]): string => (from.length === 0 ? '(new)' : from.join('|'))

const KIND_LABEL: Record<Kind, string> = { entity: 'Entity', actor: 'Actor', integration: 'Integration' }

export function renderText(result: Answer): string {
  const lines = [`${KIND_LABEL[result.kind]}: ${result.name} (${result.id})`]
  if (result.via === 'avoid') {
    lines.push(`"${result.term}" is a term to avoid here; say "${result.name}".`)
  } else if (result.via === 'state' || result.via === 'transition') {
    lines.push(`"${result.term}" is a ${result.via} of ${result.name}.`)
  }
  lines.push(result.definition)
  const row = (label: string, values: string[]): void => {
    if (values.length > 0) {
      lines.push(`${label}: ${values.join(', ')}`)
    }
  }
  row('Only in', result.only)
  row('Aliases', result.aliases)
  row('Avoid', result.avoid)
  row('Sources', result.sources)
  row('Code', result.anchors)
  row('Tables', result.tables)
  row('Relations', result.relations.map((relation) => `${relation.type} ${relation.target}${relation.targetKind === 'integration' ? ' (integration)' : ''}`))
  row('Referenced by', result.referencedBy.map((each) => `${each.entity} (${each.type})`))
  row('Used by', result.usedBy)
  if (result.mayTrigger.length > 0) {
    lines.push('May trigger:')
    for (const each of result.mayTrigger) {
      lines.push(`  ${each.entity}.${each.transition}: ${fromText(each.from)} -> ${each.to.join('|')}${onlyTag(each.only)}`)
    }
  }
  const named = result.lifecycles.length > 1 || result.lifecycles.some((each) => each.field !== 'status')
  for (const { field, initial, states, transitions, only } of result.lifecycles) {
    lines.push(`Lifecycle${named ? ` of ${field}` : ''}${initial.length > 0 ? ` (initial: ${initial.join(', ')})` : ''}${onlyTag(only)}:`)
    for (const state of states) {
      lines.push(
        `  ${state.id}${state.aliases.length > 0 ? ` (also ${state.aliases.join(', ')})` : ''}${state.ignoreCase ? ' (any case)' : ''}${state.definition ? `: ${state.definition}` : ''}${onlyTag(state.only)}${state.anchors.length > 0 ? `  [${state.anchors.join(', ')}]` : ''}`
      )
    }
    if (transitions.length > 0) {
      lines.push('  Transitions:')
      for (const transition of transitions) {
        const actors = transition.actors.length > 0 ? `  by ${transition.actors.join(', ')}` : ''
        lines.push(
          `    ${transition.id}: ${fromText(transition.from)} -> ${transition.to.join('|')}${actors}${onlyTag(transition.only)}  [${transition.anchors.join(', ')}]`
        )
      }
    }
  }
  if (result.decisions.length > 0) {
    lines.push('Decisions about the same code:')
    for (const decision of result.decisions) {
      lines.push(`  ${decision.file}: ${decision.title}`)
    }
  }
  return lines.join('\n')
}

/** The compact term table inlined into `.kimevo/AGENTS.md`: one line per node. */
export function glossary(ontology: Ontology): string {
  const line = (node: Described): string => {
    const extra = [
      node.aliases.length > 0 ? `also ${node.aliases.join(', ')}` : '',
      node.avoid.length > 0 ? `not ${node.avoid.join(', ')}` : '',
    ].filter((each) => each !== '')
    return `- **${node.name}**: ${node.definition}${extra.length > 0 ? ` (${extra.join('; ')})` : ''}`
  }
  const section = (title: string, list: Described[]): string[] => (list.length === 0 ? [] : [`### ${title}`, '', ...list.map(line), ''])
  return [
    ...section('Entities', ontology.entities),
    ...section('Actors', ontology.actors),
    ...section('Integrations', ontology.integrations),
  ]
    .join('\n')
    .trim()
}
