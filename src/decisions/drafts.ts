/**
 * Draft decision records: what `kime bootstrap` has an agent draft from the repo's docs, in
 * `.kime/decisions/drafts/`, until a person reviews each one. Drafts are not checked by `kime verify`
 * or the hooks, so unreviewed drafts never block work; `kime bootstrap check` checks them fully.
 *
 *   kime decisions accept <number>   check the draft, then move it to confirmed/ as accepted
 *   kime decisions reject <number>   delete the draft
 */

import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Kime } from '../config'
import { diskReader, readRecords } from './check'
import { checkRecords, type DecisionRecord, parseRecord, RECORD_FILE } from './records'

export const DRAFTS = 'drafts'

function draftsDir(kime: Kime): string {
  return path.join(kime.decisionsDir, DRAFTS)
}

function label(kime: Kime, absolute: string): string {
  return path.relative(path.dirname(kime.kimeDir), absolute).split(path.sep).join('/')
}

export function readDrafts(kime: Kime): DecisionRecord[] {
  const dir = draftsDir(kime)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => parseRecord(label(kime, path.join(dir, name)), readFileSync(path.join(dir, name), 'utf8')))
}

/** The next free record number, across confirmed/, pending/ and drafts/. */
export function nextNumber(kime: Kime): string {
  const ids = [...readRecords(kime), ...readDrafts(kime)].map((record) => Number(record.id)).filter(Number.isFinite)
  return String(Math.max(0, ...ids) + 1).padStart(4, '0')
}

/** Every problem with the drafts: the record checks, plus status, numbering and the count cap. */
export function checkDrafts(kime: Kime, drafts: DecisionRecord[] = readDrafts(kime)): string[] {
  const problems = checkRecords(drafts, diskReader(kime.repoRoot), new Set(), [DRAFTS])
  const taken = new Set(readRecords(kime).map((record) => record.id))
  for (const draft of drafts) {
    if (draft.fields.status !== 'proposed') {
      problems.push(`${draft.file}: a draft's status must be "proposed" until it is accepted`)
    }
    if (taken.has(draft.id)) {
      problems.push(`${draft.file}: number ${draft.id} is already used by a confirmed or pending record`)
    }
  }
  const max = kime.config.bootstrap.maxDrafts
  if (drafts.length > max) {
    problems.push(`${drafts.length} drafts, past the cap of ${max} (bootstrap.maxDrafts); keep the most valuable`)
  }
  return problems
}

function findDraft(kime: Kime, id: string): DecisionRecord | undefined {
  const wanted = id.padStart(4, '0')
  return readDrafts(kime).find((draft) => draft.id === wanted)
}

/** `kime decisions accept|reject <number>`; returns the exit code. */
export function draftCommand(kime: Kime, action: 'accept' | 'reject', id: string | undefined): number {
  const draft = id === undefined ? undefined : findDraft(kime, id)
  if (draft === undefined) {
    const names = readDrafts(kime).map((each) => each.id)
    console.error(`kime decisions ${action}: no draft ${id ?? '(none given)'}; drafts: ${names.join(', ') || 'none'}`)
    return 1
  }
  const source = path.join(path.dirname(kime.kimeDir), draft.file)
  if (action === 'reject') {
    rmSync(source)
    console.log(`rejected and deleted ${draft.file}`)
    return 0
  }
  const problems = checkDrafts(kime, [draft]).filter((problem) => !problem.includes('past the cap'))
  if (problems.length > 0) {
    console.error(`kime decisions accept: fix ${draft.file} first:`)
    for (const problem of problems) {
      console.error(`- ${problem}`)
    }
    return 1
  }
  const name = path.basename(source)
  if (!RECORD_FILE.test(name)) {
    console.error(`kime decisions accept: ${name} is not named NNNN-kebab-case-title.md`)
    return 1
  }
  const target = path.join(kime.decisionsDir, 'confirmed', name)
  const text = readFileSync(source, 'utf8').replace(/^status:\s*proposed\b/m, 'status: accepted')
  writeFileSync(source, text)
  renameSync(source, target)
  console.log(`accepted ${draft.file} -> ${label(kime, target)}`)
  return 0
}
