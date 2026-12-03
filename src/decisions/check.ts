/**
 * Reads a repo's decision records from disk and checks them against the code of the checkout Kime
 * runs in (main or a worktree):
 *
 *   kime decisions check            check every record; exit non-zero on any problem
 *   kime decisions check --changed  also list the records whose anchors this branch touches
 *   kime decisions touched < files  list the records anchored to the files named on stdin, one
 *                                   per line, as `- <absolute path>: <title>` (used by hooks)
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Kime } from '../config'
import { changedFiles, refExists, refReader } from '../git'
import {
  checkRecords,
  type DecisionRecord,
  FOLDERS,
  overdueRecords,
  parseRecord,
  pendingSkipped,
  readyToConfirm,
  recordsTouchedBy,
  type RepoReader,
} from './records'

/** How a record's path is shown: relative to the folder holding `.kime/`, e.g. `.kime/decisions/pending/0001-x.md`. */
function label(kime: Kime, absolute: string): string {
  return path.relative(path.dirname(kime.kimeDir), absolute).split(path.sep).join('/')
}

/** The absolute path of a record, from its label. */
/** Where a record is: relative to the checkout when it is inside it, else absolute (local mode, from a worktree). */
export function recordPath(kime: Kime, record: DecisionRecord): string {
  const absolute = path.join(path.dirname(kime.kimeDir), record.file)
  const relative = path.relative(kime.repoRoot, absolute)
  return relative.startsWith('..') || path.isAbsolute(relative) ? absolute : relative.split(path.sep).join('/')
}

export function readRecords(kime: Kime): DecisionRecord[] {
  const dir = kime.decisionsDir
  if (!existsSync(dir)) {
    return []
  }
  const isRecord = (name: string): boolean =>
    name.endsWith('.md') && name !== 'README.md' && name !== 'TEMPLATE.md'
  const read = (folder: string, name: string): DecisionRecord => {
    const absolute = path.join(dir, folder, name)
    return parseRecord(label(kime, absolute), readFileSync(absolute, 'utf8'))
  }
  // A record left at the top level is read too, so the check can say where it belongs.
  const loose = readdirSync(dir).filter(isRecord).map((name) => read('', name))
  const filed = FOLDERS.flatMap((folder) =>
    existsSync(path.join(dir, folder))
      ? readdirSync(path.join(dir, folder))
          .filter(isRecord)
          .map((name) => read(folder, name))
      : []
  )
  return [...loose, ...filed].sort((a, b) => a.id.localeCompare(b.id))
}

export function diskReader(root: string): RepoReader {
  return {
    exists: (file) => existsSync(path.join(root, file)),
    read: (file) => readFileSync(path.join(root, file), 'utf8'),
  }
}

export type CheckReport = {
  records: DecisionRecord[]
  errors: string[]
  overdue: DecisionRecord[]
  /** Pending records whose work has reached main, with the refs checked. */
  ready: DecisionRecord[]
  mainRefs: string[]
  skipped: DecisionRecord[]
  touched: DecisionRecord[]
}

export function runCheck(kime: Kime, options: { changed: boolean; today?: string }): CheckReport {
  const records = readRecords(kime)
  const touched = options.changed
    ? recordsTouchedBy(records, changedFiles(kime.repoRoot, kime.config.baseRefs))
    : []
  const touchedFiles = new Set(touched.map((record) => record.file))
  const mainRefs = kime.config.mainRefs.filter((ref) => refExists(kime.repoRoot, ref))
  const readers = mainRefs.map((ref) => refReader(kime.repoRoot, ref))
  return {
    records,
    errors: checkRecords(records, diskReader(kime.repoRoot), touchedFiles),
    overdue: overdueRecords(records, options.today ?? new Date().toISOString().slice(0, 10)),
    ready: records.filter((record) => readers.some((reader) => readyToConfirm([record], reader).length > 0)),
    mainRefs,
    skipped: pendingSkipped(records, touchedFiles),
    touched,
  }
}

/** Prints a report the way the CLI shows it; returns the exit code. */
export function printReport(report: CheckReport, decisionsLabel: string): number {
  for (const record of report.overdue) {
    console.warn(`warning: ${record.file} was due for review on ${String(record.fields.review_by)}`)
  }
  if (report.ready.length > 0) {
    console.warn(
      `These pending records now resolve on ${report.mainRefs.join(' or ')}: their work is merged. Confirm each still holds, then move it to confirmed/:`
    )
    for (const record of report.ready) {
      console.warn(`- ${record.file}: ${record.title}`)
    }
  }
  if (report.skipped.length > 0) {
    console.log(
      `${report.skipped.length} pending record(s) not checked here; their anchors and evidence are checked only on a branch whose changes touch them (--changed): ${report.skipped.map((record) => record.id).join(', ')}`
    )
  }
  if (report.touched.length > 0) {
    console.log('This change touches code that these decision records are about. Confirm each still holds:')
    for (const record of report.touched) {
      console.log(`- ${record.file}: ${record.title}`)
    }
  }
  if (report.errors.length > 0) {
    console.error(`${report.errors.length} problem(s) in ${decisionsLabel}:`)
    for (const error of report.errors) {
      console.error(`- ${error}`)
    }
    return 1
  }
  console.log(
    `${report.records.length - report.skipped.length} decision records checked: anchors and evidence all resolve.`
  )
  return 0
}

/** `kime decisions check [--changed]`; returns the exit code. */
export function checkCommand(kime: Kime, args: string[]): number {
  const report = runCheck(kime, { changed: args.includes('--changed') })
  return printReport(report, label(kime, kime.decisionsDir))
}

/** The records anchored to `files`, as `- <absolute path>: <title>` lines. */
export function touchedLines(kime: Kime, files: string[]): string[] {
  return recordsTouchedBy(readRecords(kime), files).map(
    (record) => `- ${recordPath(kime, record)}: ${record.title}`
  )
}
