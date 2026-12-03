/**
 * Draft decision records: what `kimevo bootstrap` has an agent draft from the repo's docs, in
 * `.kimevo/decisions/drafts/`, until a person reviews each one. Drafts are not checked by `kimevo verify`
 * or the hooks, so unreviewed drafts never block work; `kimevo bootstrap check` checks them fully.
 *
 *   kimevo decisions accept <number>   check the draft, then move it to confirmed/ as accepted
 *   kimevo decisions reject <number>   delete the draft
 */

import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo } from '../config'
import { diskReader, readRecords } from './check'
import { checkRecords, type DecisionRecord, parseRecord, RECORD_FILE } from './records'

export const DRAFTS = 'drafts'

function draftsDir(kimevo: Kimevo): string {
  return path.join(kimevo.decisionsDir, DRAFTS)
}

function label(kimevo: Kimevo, absolute: string): string {
  return path.relative(path.dirname(kimevo.kimevoDir), absolute).split(path.sep).join('/')
}

export function readDrafts(kimevo: Kimevo): DecisionRecord[] {
  const dir = draftsDir(kimevo)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => parseRecord(label(kimevo, path.join(dir, name)), readFileSync(path.join(dir, name), 'utf8')))
}

/** The next free record number, across confirmed/, pending/ and drafts/. */
export function nextNumber(kimevo: Kimevo): string {
  const ids = [...readRecords(kimevo), ...readDrafts(kimevo)].map((record) => Number(record.id)).filter(Number.isFinite)
  return String(Math.max(0, ...ids) + 1).padStart(4, '0')
}

/** Every problem with the drafts: the record checks, plus status, numbering and the count cap. */
export function checkDrafts(kimevo: Kimevo, drafts: DecisionRecord[] = readDrafts(kimevo)): string[] {
  const problems = checkRecords(drafts, diskReader(kimevo.repoRoot), new Set(), [DRAFTS])
  const taken = new Set(readRecords(kimevo).map((record) => record.id))
  for (const draft of drafts) {
    if (draft.fields.status !== 'proposed') {
      problems.push(`${draft.file}: a draft's status must be "proposed" until it is accepted`)
    }
    if (taken.has(draft.id)) {
      problems.push(`${draft.file}: number ${draft.id} is already used by a confirmed or pending record`)
    }
  }
  const max = kimevo.config.bootstrap.maxDrafts
  if (drafts.length > max) {
    problems.push(`${drafts.length} drafts, past the cap of ${max} (bootstrap.maxDrafts); keep the most valuable`)
  }
  return problems
}

function findDraft(kimevo: Kimevo, id: string): DecisionRecord | undefined {
  const wanted = id.padStart(4, '0')
  return readDrafts(kimevo).find((draft) => draft.id === wanted)
}

/** `kimevo decisions accept|reject <number>`; returns the exit code. */
export function draftCommand(kimevo: Kimevo, action: 'accept' | 'reject', id: string | undefined): number {
  const draft = id === undefined ? undefined : findDraft(kimevo, id)
  if (draft === undefined) {
    const names = readDrafts(kimevo).map((each) => each.id)
    console.error(`kimevo decisions ${action}: no draft ${id ?? '(none given)'}; drafts: ${names.join(', ') || 'none'}`)
    return 1
  }
  const source = path.join(path.dirname(kimevo.kimevoDir), draft.file)
  if (action === 'reject') {
    rmSync(source)
    console.log(`rejected and deleted ${draft.file}`)
    return 0
  }
  const problems = checkDrafts(kimevo, [draft]).filter((problem) => !problem.includes('past the cap'))
  if (problems.length > 0) {
    console.error(`kimevo decisions accept: fix ${draft.file} first:`)
    for (const problem of problems) {
      console.error(`- ${problem}`)
    }
    return 1
  }
  const name = path.basename(source)
  if (!RECORD_FILE.test(name)) {
    console.error(`kimevo decisions accept: ${name} is not named NNNN-kebab-case-title.md`)
    return 1
  }
  const target = path.join(kimevo.decisionsDir, 'confirmed', name)
  const text = readFileSync(source, 'utf8').replace(/^status:\s*proposed\b/m, 'status: accepted')
  writeFileSync(source, text)
  renameSync(source, target)
  console.log(`accepted ${draft.file} -> ${label(kimevo, target)}`)
  return 0
}
