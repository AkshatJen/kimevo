/**
 * The curated ontology: the repo's domain as people would explain it, anchored to the code.
 *
 *   .kimevo/ontology/entities/<id>.yaml   one entity: definition, terms, relations, states, transitions
 *   .kimevo/ontology/actors.yaml          who acts: patient, support agent, system, ...
 *   .kimevo/ontology/integrations.yaml    external systems the code talks to
 *
 * The format is in the ontology README (templates/ontology/README.md).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { parse } from 'yaml'

export const RELATION_TYPES = ['belongs_to', 'has_many', 'part_of', 'uses', 'related_to'] as const
export type RelationType = (typeof RELATION_TYPES)[number]

/** What every named node has. */
export type Described = {
  id: string
  name: string
  definition: string
  aliases: string[]
  avoid: string[]
  sources: string[]
  anchors: string[]
  /** The variants it exists in (`ontology.variants` in config); empty means all of them. */
  only: string[]
}

/**
 * `aliases`: other spellings of the same value the code accepts (`cancelled` for `canceled`).
 * `ignoreCase`: the code accepts the value in any letter case (`Archived`, `ARCHIVED`).
 */
export type State = { id: string; definition?: string; aliases: string[]; ignoreCase: boolean; anchors: string[]; only: string[] }

export type Transition = {
  id: string
  from: string[]
  /** The states it may lead to; several when the code picks one from facts. */
  to: string[]
  /** Empty `from` means the transition creates the record. */
  actors: string[]
  definition?: string
  anchors: string[]
  sources: string[]
  only: string[]
}

/** One status field of an entity and how it changes. `only` and `ignoreCase` apply to all of it. */
export type Lifecycle = { field: string; states: State[]; initial: string[]; transitions: Transition[]; only: string[]; ignoreCase: boolean }

export type Entity = Described & {
  storedIn: string[]
  relations: { type: string; target: string }[]
  lifecycles: Lifecycle[]
  /** The file used both `lifecycles:` and the top-level shorthand (`states`/`initial`/`transitions`). */
  mixesLifecycleForms: boolean
}

/** The field the top-level `states` / `initial` / `transitions` shorthand describes. */
export const DEFAULT_FIELD = 'status'

export type Ontology = {
  entities: Entity[]
  actors: Described[]
  integrations: Described[]
  /** Problems reading the files: bad YAML, wrong shapes. */
  problems: string[]
}

export const ONTOLOGY_DIR = 'ontology'
/** Drafts mirror the live layout inside the ontology folder. */
export const ONTOLOGY_DRAFTS = 'drafts'

function strings(value: unknown): string[] {
  if (value === undefined || value === null) {
    return []
  }
  const list = Array.isArray(value) ? value : [value]
  return list.map((each) => String(each))
}

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function described(raw: Record<string, unknown>): Described {
  const id = text(raw.id)
  return {
    id,
    name: text(raw.name) || id,
    definition: text(raw.definition),
    aliases: strings(raw.aliases),
    avoid: strings(raw.avoid),
    sources: strings(raw.sources),
    anchors: strings(raw.anchors),
    only: strings(raw.only),
  }
}

function lifecycle(field: string, raw: Record<string, unknown>, isShorthand: boolean): Lifecycle {
  return {
    field,
    // The shorthand sits at the top of the entity, where `only` is the entity's own.
    only: isShorthand ? [] : strings(raw.only),
    ignoreCase: raw.ignoreCase === true,
    states: (Array.isArray(raw.states) ? raw.states : []).map((each) => {
      const state = record(each)
      return {
        id: text(state.id),
        definition: text(state.definition) || undefined,
        aliases: strings(state.aliases),
        ignoreCase: state.ignoreCase === true || raw.ignoreCase === true,
        anchors: strings(state.anchors),
        only: strings(state.only),
      }
    }),
    initial: strings(raw.initial),
    transitions: (Array.isArray(raw.transitions) ? raw.transitions : []).map((each) => {
      const transition = record(each)
      return {
        id: text(transition.id),
        from: strings(transition.from),
        to: strings(transition.to),
        actors: strings(transition.actors),
        definition: text(transition.definition) || undefined,
        anchors: strings(transition.anchors),
        sources: strings(transition.sources),
        only: strings(transition.only),
      }
    }),
  }
}

export function toEntity(raw: Record<string, unknown>): Entity {
  const hasShorthand = raw.states !== undefined || raw.initial !== undefined || raw.transitions !== undefined
  const fields = Object.entries(record(raw.lifecycles)).map(([field, body]) => lifecycle(field, record(body), false))
  const shorthand = hasShorthand ? [lifecycle(DEFAULT_FIELD, raw, true)] : []
  return {
    ...described(raw),
    storedIn: strings(raw.stored_in),
    relations: (Array.isArray(raw.relations) ? raw.relations : []).map((each) => {
      const relation = record(each)
      return { type: text(relation.type), target: text(relation.target) }
    }),
    lifecycles: [...shorthand, ...fields],
    mixesLifecycleForms: hasShorthand && raw.lifecycles !== undefined,
  }
}

/** Every transition of an entity, across its lifecycles. */
export function transitionsOf(entity: Entity): (Transition & { field: string })[] {
  return entity.lifecycles.flatMap((each) => each.transitions.map((transition) => ({ ...transition, field: each.field })))
}

/** Every state of an entity, across its lifecycles. */
export function statesOf(entity: Entity): (State & { field: string })[] {
  return entity.lifecycles.flatMap((each) => each.states.map((state) => ({ ...state, field: each.field })))
}

/** Parses one YAML file; a problem (labelled with `label`) instead of throwing. */
function parseFile(file: string, label: string, problems: string[]): unknown {
  try {
    return parse(readFileSync(file, 'utf8'))
  } catch (error) {
    problems.push(`${label}: not valid YAML: ${(error as Error).message.split('\n')[0] ?? ''}`)
    return undefined
  }
}

function list(file: string, label: string, problems: string[]): Described[] {
  if (!existsSync(file)) {
    return []
  }
  const parsed = parseFile(file, label, problems)
  if (parsed === undefined || parsed === null) {
    return []
  }
  if (!Array.isArray(parsed)) {
    problems.push(`${label}: must be a list of entries`)
    return []
  }
  return parsed.map((each) => described(record(each)))
}

/** `actors.yaml` / `integrations.yaml` in `dir` that hold an empty list: better left out. */
export function emptyListFiles(dir: string): string[] {
  return ['actors.yaml', 'integrations.yaml'].filter((name) => {
    const file = path.join(dir, name)
    if (!existsSync(file)) {
      return false
    }
    try {
      const parsed: unknown = parse(readFileSync(file, 'utf8'))
      return parsed === null || (Array.isArray(parsed) && parsed.length === 0)
    } catch {
      return false // reported as a parse problem
    }
  })
}

/** The ontology in `<kimevoDir>/ontology/`, with `labelBase` the folder paths in messages are relative to. */
export function loadOntology(kimevoDir: string, labelBase: string = path.dirname(kimevoDir)): Ontology {
  return loadOntologyAt(path.join(kimevoDir, ONTOLOGY_DIR), labelBase)
}

/** The ontology laid out in `dir` (the live one, or the drafts that mirror it). */
export function loadOntologyAt(dir: string, labelBase: string): Ontology {
  const label = (file: string): string => path.relative(labelBase, file).split(path.sep).join('/')
  const problems: string[] = []
  const entitiesDir = path.join(dir, 'entities')
  const entities = existsSync(entitiesDir)
    ? readdirSync(entitiesDir)
        .filter((name) => /\.ya?ml$/.test(name))
        .sort()
        .flatMap((name) => {
          const file = path.join(entitiesDir, name)
          const parsed = parseFile(file, label(file), problems)
          if (parsed === undefined) {
            return []
          }
          const entity = toEntity(record(parsed))
          const expected = name.replace(/\.ya?ml$/, '')
          if (entity.id !== expected) {
            problems.push(`${label(file)}: id "${entity.id}" must match the file name ("${expected}")`)
          }
          return [entity]
        })
    : []
  const actors = list(path.join(dir, 'actors.yaml'), label(path.join(dir, 'actors.yaml')), problems)
  const integrations = list(path.join(dir, 'integrations.yaml'), label(path.join(dir, 'integrations.yaml')), problems)
  return { entities, actors, integrations, problems }
}

export function isEmpty(ontology: Ontology): boolean {
  return ontology.entities.length + ontology.actors.length + ontology.integrations.length === 0
}
