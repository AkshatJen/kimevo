/**
 * Ontology drafts: what `kime bootstrap` has an agent draft, in `.kime/ontology/drafts/` (the same
 * layout as the live ontology), until a person reviews each entry. Agents do not rely on drafts.
 *
 *   kime ontology accept <id> | --all   check an entry against the live ontology and the code, then move it in
 *                                       (an entity brings the drafted actors and integrations it needs)
 *   kime ontology reject <id> | --all   delete a draft entry
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { Document, isSeq, parseDocument, type YAMLSeq } from 'yaml'

import type { Kime } from '../config'
import { applyPlan, planInit } from '../init/init'
import { ontologyOf, ontologyProblems } from './command'
import { type Described, type Entity, loadOntologyAt, ONTOLOGY_DIR, ONTOLOGY_DRAFTS, type Ontology, transitionsOf } from './model'

type ListFile = 'actors.yaml' | 'integrations.yaml'

export function draftsDir(kime: Kime): string {
  return path.join(kime.kimeDir, ONTOLOGY_DIR, ONTOLOGY_DRAFTS)
}

export function loadDrafts(kime: Kime): Ontology {
  return loadOntologyAt(draftsDir(kime), path.dirname(kime.kimeDir))
}

function combine(a: Ontology, b: Ontology): Ontology {
  return {
    entities: [...a.entities, ...b.entities],
    actors: [...a.actors, ...b.actors],
    integrations: [...a.integrations, ...b.integrations],
    problems: [...a.problems, ...b.problems],
  }
}

const only = (list: Described[], ids: Set<string>): Described[] => list.filter((node) => ids.has(node.id))

/** Problems `extra` adds to the live ontology: those of live + extra that live alone does not have. */
function addedProblems(kime: Kime, live: Ontology, extra: Ontology): string[] {
  const before = new Set(ontologyProblems(kime, live))
  return ontologyProblems(kime, combine(live, extra)).filter((problem) => !before.has(problem))
}

/** Every problem with the drafts, checked together with the live ontology they will join. */
export function checkOntologyDrafts(kime: Kime, drafts: Ontology = loadDrafts(kime)): string[] {
  const live = ontologyOf(kime)
  // Ids are unique within a kind: a drafted actor may share an entity's id, not another actor's.
  const kinds: [string, Described[], Described[]][] = [
    ['entity', drafts.entities, live.entities],
    ['actor', drafts.actors, live.actors],
    ['integration', drafts.integrations, live.integrations],
  ]
  const existing = kinds.flatMap(([kind, drafted, liveNodes]) => {
    const liveIds = new Set(liveNodes.map((node) => node.id))
    return drafted.filter((node) => liveIds.has(node.id)).map((node) => `${kind} ${node.id}: already in the live ontology; edit it there by hand`)
  })
  const clashes = new Set(existing.map((problem) => problem.split(':')[0]))
  const problems = [
    ...existing,
    ...addedProblems(kime, live, drafts).filter((problem) => !(/: id used twice$/.test(problem) && clashes.has(problem.split(':')[0]))),
  ]
  if (drafts.entities.length > kime.config.bootstrap.maxEntities) {
    problems.push(`${drafts.entities.length} drafted entities, past the cap of ${kime.config.bootstrap.maxEntities} (bootstrap.maxEntities); keep the most central`)
  }
  return problems
}

/** Edits a YAML list file, keeping its comments: removes the entry with `id`, or appends `entry`. */
function editList(file: string, change: { remove?: string; append?: unknown }): void {
  let doc: Document = existsSync(file) ? parseDocument(readFileSync(file, 'utf8')) : new Document([])
  if (!isSeq(doc.contents)) {
    doc = new Document([])
  }
  const seq = doc.contents as YAMLSeq
  if (change.remove !== undefined) {
    seq.items = seq.items.filter((item) => (doc.createNode(item).toJSON() as { id?: string } | null)?.id !== change.remove)
  }
  if (change.append !== undefined) {
    seq.items.push(doc.createNode(change.append))
  }
  if (seq.items.length === 0 && change.append === undefined) {
    rmSync(file, { force: true })
    return
  }
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, doc.toString())
}

/** The raw YAML entry with `id` in a list file, with every field as written. */
function rawEntry(file: string, id: string): unknown {
  const parsed = parseDocument(readFileSync(file, 'utf8')).toJSON() as { id?: string }[] | null
  return (parsed ?? []).find((entry) => entry?.id === id)
}

type Plan = { entity?: Entity; actors: string[]; integrations: string[] }

/** What accepting `id` moves in: the entry, and for an entity the drafted actors and integrations it needs. */
function planAccept(live: Ontology, drafts: Ontology, id: string, kind?: Kind): Plan | string {
  const ids = (nodes: Described[]): Set<string> => new Set(nodes.map((node) => node.id))
  const liveEntities = ids(live.entities)
  const liveActors = ids(live.actors)
  const liveIntegrations = ids(live.integrations)
  const entity = kind === undefined || kind === 'entity' ? drafts.entities.find((each) => each.id === id) : undefined
  if (entity) {
    const draftEntities = ids(drafts.entities)
    const pending = entity.relations
      .map((relation) => relation.target)
      .filter((target) => draftEntities.has(target) && !liveEntities.has(target) && !liveIntegrations.has(target) && target !== id)
    if (pending.length > 0) {
      return `entity ${id} relates to drafted ${pending.join(', ')}: accept ${pending.length > 1 ? 'those' : 'it'} first`
    }
    const actors = [...new Set(transitionsOf(entity).flatMap((transition) => transition.actors))].filter(
      (actor) => !liveActors.has(actor) && drafts.actors.some((each) => each.id === actor)
    )
    const integrations = entity.relations
      .map((relation) => relation.target)
      .filter((target) => !liveIntegrations.has(target) && !liveEntities.has(target) && drafts.integrations.some((each) => each.id === target))
    return { entity, actors, integrations: [...new Set(integrations)] }
  }
  if ((kind === undefined || kind === 'actor') && drafts.actors.some((each) => each.id === id)) {
    return { actors: [id], integrations: [] }
  }
  if ((kind === undefined || kind === 'integration') && drafts.integrations.some((each) => each.id === id)) {
    return { actors: [], integrations: [id] }
  }
  return `no drafted ${kind ?? 'entity, actor or integration'} "${id}"`
}

function accept(kime: Kime, id: string, kind?: Kind): string | undefined {
  const live = ontologyOf(kime)
  const drafts = loadDrafts(kime)
  const plan = planAccept(live, drafts, id, kind)
  if (typeof plan === 'string') {
    return plan
  }
  const actorIds = new Set(plan.actors)
  const integrationIds = new Set(plan.integrations)
  const extra: Ontology = {
    entities: plan.entity ? [plan.entity] : [],
    actors: only(drafts.actors, actorIds),
    integrations: only(drafts.integrations, integrationIds),
    problems: [],
  }
  const problems = addedProblems(kime, live, extra)
  if (problems.length > 0) {
    return `cannot accept ${id}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`
  }
  const liveDir = path.join(kime.kimeDir, ONTOLOGY_DIR)
  const draftDir = draftsDir(kime)
  if (plan.entity) {
    const from = ['yaml', 'yml'].map((ext) => path.join(draftDir, 'entities', `${id}.${ext}`)).find((file) => existsSync(file))
    if (from) {
      mkdirSync(path.join(liveDir, 'entities'), { recursive: true })
      renameSync(from, path.join(liveDir, 'entities', path.basename(from)))
    }
  }
  const move = (file: ListFile, ids: Set<string>): void => {
    for (const each of ids) {
      editList(path.join(liveDir, file), { append: rawEntry(path.join(draftDir, file), each) })
      editList(path.join(draftDir, file), { remove: each })
    }
  }
  move('actors.yaml', actorIds)
  move('integrations.yaml', integrationIds)
  const brought = [...plan.actors, ...plan.integrations]
  console.log(`accepted ${id}${brought.length > 0 ? ` (with ${brought.join(', ')})` : ''}`)
  return undefined
}

function reject(kime: Kime, id: string, kind?: Kind): string | undefined {
  const dir = draftsDir(kime)
  const entityFile =
    kind === undefined || kind === 'entity'
      ? ['yaml', 'yml'].map((ext) => path.join(dir, 'entities', `${id}.${ext}`)).find((file) => existsSync(file))
      : undefined
  if (entityFile) {
    rmSync(entityFile)
  } else {
    const drafts = loadDrafts(kime)
    const file: ListFile | undefined =
      (kind === undefined || kind === 'actor') && drafts.actors.some((each) => each.id === id)
        ? 'actors.yaml'
        : (kind === undefined || kind === 'integration') && drafts.integrations.some((each) => each.id === id)
          ? 'integrations.yaml'
          : undefined
    if (file === undefined) {
      return `no drafted ${kind ?? 'entity, actor or integration'} "${id}"`
    }
    editList(path.join(dir, file), { remove: id })
  }
  console.log(`rejected and deleted draft ${id}`)
  return undefined
}

/** Entities in an order where each comes after the drafted entities it relates to. */
function acceptOrder(drafts: Ontology): string[] {
  const ids = new Set(drafts.entities.map((entity) => entity.id))
  const done: string[] = []
  let left = [...drafts.entities]
  while (left.length > 0) {
    const ready = left.filter((entity) => entity.relations.every((relation) => !ids.has(relation.target) || done.includes(relation.target) || relation.target === entity.id))
    // A cycle of relations: take them as they are; accept reports what blocks.
    const batch = ready.length > 0 ? ready : left
    done.push(...batch.map((entity) => entity.id))
    left = left.filter((entity) => !batch.includes(entity))
  }
  return done
}

/** `kime ontology accept|reject <id> | <kind>:<id> | --all`; returns the exit code. */
export function draftsCommand(kime: Kime, action: 'accept' | 'reject', target: string | undefined): number {
  if (target === undefined) {
    console.error(`kime ontology ${action}: name a drafted id (or entity:<id>, actor:<id>, integration:<id>), or --all`)
    return 1
  }
  const drafts = loadDrafts(kime)
  const named = (kind: Kind, list: Described[]): Target[] => list.map((node) => ({ kind, id: node.id }))
  const targets: Target[] =
    target === '--all'
      ? [
          ...(action === 'accept' ? acceptOrder(drafts).map((id) => ({ kind: 'entity' as const, id })) : named('entity', drafts.entities)),
          ...named('actor', drafts.actors),
          ...named('integration', drafts.integrations),
        ]
      : [parseTarget(target)]
  const failures: string[] = []
  let accepted = 0
  for (const each of targets) {
    // An actor or integration may already have come in with an entity.
    if (target === '--all' && !stillDrafted(kime, each)) {
      continue
    }
    const problem = action === 'accept' ? accept(kime, each.id, each.kind) : reject(kime, each.id, each.kind)
    if (problem !== undefined) {
      failures.push(problem)
    } else if (action === 'accept') {
      accepted++
    }
  }
  if (accepted > 0) {
    applyPlan(planInit(kime.repoRoot, {})) // the term table in .kime/AGENTS.md changed
  }
  for (const failure of failures) {
    console.error(failure)
  }
  return failures.length > 0 ? 1 : 0
}

type Kind = 'entity' | 'actor' | 'integration'
type Target = { kind?: Kind; id: string }

/** `actor:patient` names one kind; a bare id means the entity, else the actor, else the integration. */
function parseTarget(target: string): Target {
  const match = /^(entity|actor|integration):(.+)$/.exec(target)
  return match ? { kind: match[1] as Kind, id: match[2] ?? '' } : { id: target }
}

function stillDrafted(kime: Kime, target: Target): boolean {
  const drafts = loadDrafts(kime)
  const list = target.kind === 'actor' ? drafts.actors : target.kind === 'integration' ? drafts.integrations : drafts.entities
  return list.some((node) => node.id === target.id)
}
