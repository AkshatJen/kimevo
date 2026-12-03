/**
 * Decision records: one short Markdown file per decision, with front matter that anchors it to the
 * code it is about and the tests that prove it. The checks here keep a record from silently going
 * stale. They are pure: they read the repo through a RepoReader.
 *
 * Records live in two folders:
 *
 * - `confirmed/`: the decision holds in the code on main. Every check applies, everywhere.
 * - `pending/`: work that is not on main yet. Front matter and supersession are checked everywhere;
 *   anchors and evidence only when this branch's changes touch a file the record is anchored to,
 *   since elsewhere its code is not expected to exist.
 *
 * What is checked (the format is in the decisions README):
 *
 * - The front matter has the required keys, and `status` / `type` take known values.
 * - Every anchor (`path#symbol`) names a file that exists and a symbol it declares (see anchors.ts).
 * - Every piece of evidence (`path > describe title > test title`) names a test file that exists
 *   and defines a test with each title.
 * - Every source written as a path (`docs/x.md#Heading`) resolves like a rule citation; free-text
 *   sources (`PR #902`, a ticket) are left alone.
 * - An accepted invariant has at least one piece of evidence: an invariant nothing tests is a hope.
 * - `supersedes` / `superseded_by` name records that exist and point back at each other.
 */

import path from 'node:path'

import { citationProblem } from '../rules/rules'
import { hasSymbol, hasTestTitle } from './anchors'

export const RECORD_FILE = /^(\d{4})-[a-z0-9-]+\.md$/
export const FOLDERS = ['confirmed', 'pending'] as const
const STATUSES = ['proposed', 'accepted', 'superseded']
const TYPES = ['decision', 'invariant', 'model']
const REQUIRED_KEYS = ['status', 'type', 'decided', 'anchors']

export type DecisionRecord = {
  id: string
  /** Path as shown in messages, e.g. `.kimevo/decisions/confirmed/0001-x.md`. */
  file: string
  title: string
  fields: Record<string, string | string[]>
}

/** How the checker reads the repo, so tests can give it files that do not exist on disk. */
export type RepoReader = {
  exists: (file: string) => boolean
  read: (file: string) => string
}

/**
 * Reads a record's front matter: `key: value` lines, or `key:` followed by `  - item` lines for a
 * list. ` # ` (a hash between spaces) starts a comment, so `PR #902` and `path#symbol` are kept.
 * Nothing else of YAML is supported, so a record stays trivially diffable.
 */
export function parseRecord(file: string, text: string): DecisionRecord {
  const id = RECORD_FILE.exec(path.basename(file))?.[1] ?? path.basename(file)
  const lines = text.split('\n')
  const fields: Record<string, string | string[]> = {}
  if (lines[0] !== '---') {
    return { id, file, title: '', fields }
  }
  const end = lines.indexOf('---', 1)
  let list: string[] | undefined
  for (const line of lines.slice(1, end === -1 ? lines.length : end)) {
    const content = line.replace(/\s+#\s.*$/, '')
    const item = /^\s+-\s+(.*)$/.exec(content)
    const pair = /^([a-z_]+):\s*(.*)$/.exec(content)
    if (item?.[1] !== undefined && list) {
      list.push(item[1].trim())
    } else if (pair?.[1] !== undefined && pair[2] === '') {
      list = []
      fields[pair[1]] = list
    } else if (pair?.[1] !== undefined) {
      fields[pair[1]] = (pair[2] ?? '').trim()
      list = undefined
    }
  }
  const heading = lines.slice(end + 1).find((line) => line.startsWith('# '))
  return { id, file, title: heading ? heading.slice(2).trim() : '', fields }
}

/** A front-matter list: block items, an inline `[a, b]` (`[]` is empty), or one bare value. */
export function listOf(value: string | string[] | undefined): string[] {
  if (value === undefined || value === '' || value === 'none') {
    return []
  }
  if (Array.isArray(value)) {
    return value
  }
  const inline = /^\[(.*)\]$/.exec(value)
  return inline ? (inline[1] ?? '').split(',').map((item) => item.trim()).filter((item) => item !== '') : [value]
}

/** Splits `path#symbol` (the symbol is optional). */
export function parseAnchor(anchor: string): { file: string; symbol?: string } {
  const hash = anchor.indexOf('#')
  return hash === -1 ? { file: anchor } : { file: anchor.slice(0, hash), symbol: anchor.slice(hash + 1) }
}

/** Splits `path > title > title` into the file and the titles that must all appear in it. */
export function parseEvidence(evidence: string): { file: string; titles: string[] } {
  const [file = '', ...titles] = evidence.split(' > ').map((part) => part.trim())
  return { file, titles }
}

/** The folder a record sits in: `confirmed`, `pending`, or anything else (which is a problem). */
export function folderOf(record: DecisionRecord): string {
  return path.basename(path.dirname(record.file))
}

function frontMatterProblems(record: DecisionRecord, folders: readonly string[]): string[] {
  const problems: string[] = []
  if (!folders.includes(folderOf(record))) {
    problems.push(`must be in ${folders.map((folder) => `${folder}/`).join(' or ')}`)
  }
  if (!RECORD_FILE.test(path.basename(record.file))) {
    problems.push('file name must be NNNN-kebab-case-title.md')
  }
  if (record.title === '') {
    problems.push('needs a "# Title" heading after the front matter')
  }
  for (const key of REQUIRED_KEYS) {
    if (record.fields[key] === undefined) {
      problems.push(`missing "${key}"`)
    }
  }
  const { status, type, decided } = record.fields
  if (typeof decided === 'string' && !/^(\d{4}-\d{2}-\d{2}|unknown)$/.test(decided)) {
    problems.push(`decided "${decided}" must be a date (YYYY-MM-DD) or unknown`)
  }
  if (typeof status === 'string' && !STATUSES.includes(status)) {
    problems.push(`status "${status}" is not one of ${STATUSES.join(', ')}`)
  }
  if (typeof type === 'string' && !TYPES.includes(type)) {
    problems.push(`type "${type}" is not one of ${TYPES.join(', ')}`)
  }
  return problems
}

export function anchorProblems(record: DecisionRecord, repo: RepoReader): string[] {
  const anchors = listOf(record.fields.anchors)
  const problems: string[] = []
  if (record.fields.anchors !== undefined && anchors.length === 0) {
    problems.push('needs at least one anchor: the code the record is about')
  }
  for (const anchor of anchors) {
    const { file, symbol } = parseAnchor(anchor)
    if (!repo.exists(file)) {
      problems.push(`anchor ${anchor}: ${file} does not exist`)
    } else if (symbol !== undefined && !hasSymbol(file, repo.read(file), symbol)) {
      problems.push(`anchor ${anchor}: ${file} does not declare "${symbol}"`)
    }
  }
  return problems
}

export function evidenceProblems(record: DecisionRecord, repo: RepoReader): string[] {
  const evidence = listOf(record.fields.evidence)
  const problems: string[] = []
  const { status, type } = record.fields
  if (status === 'accepted' && type === 'invariant' && evidence.length === 0) {
    problems.push('an accepted invariant needs evidence: a test that fails if the invariant breaks')
  }
  for (const each of evidence) {
    const { file, titles } = parseEvidence(each)
    if (!repo.exists(file)) {
      problems.push(`evidence ${each}: ${file} does not exist`)
      continue
    }
    if (titles.length === 0) {
      problems.push(`evidence ${each}: name the test, as "path > describe title > test title"`)
      continue
    }
    const source = repo.read(file)
    for (const title of titles.filter((each) => !hasTestTitle(file, source, each))) {
      problems.push(`evidence ${each}: ${file} has no test titled "${title}"`)
    }
  }
  return problems
}

/** A source written as a path, optionally with `#heading`: the whole entry, no spaces before the `#`. */
const PATH_SOURCE = /^[^\s#]+\.[A-Za-z0-9]+(#.*)?$/

export function sourceProblems(record: DecisionRecord, repo: RepoReader): string[] {
  return listOf(record.fields.sources)
    .filter((source) => PATH_SOURCE.test(source))
    .flatMap((source) => {
      const problem = citationProblem(source, repo)
      return problem === undefined ? [] : [`source ${source}: ${problem}`]
    })
}

/** Checks that each record `key` points at names a record whose opposite key points back. */
function linkProblems(
  record: DecisionRecord,
  records: Map<string, DecisionRecord>,
  key: 'supersedes' | 'superseded_by'
): string[] {
  const backKey = key === 'supersedes' ? 'superseded_by' : 'supersedes'
  return listOf(record.fields[key]).flatMap((other) => {
    const target = records.get(other)
    if (!target) {
      return [`${key} ${other}, which does not exist`]
    }
    if (!listOf(target.fields[backKey]).includes(record.id)) {
      return [`${key} ${other}, but ${target.file} does not say ${backKey}: ${record.id}`]
    }
    return []
  })
}

function supersessionProblems(record: DecisionRecord, records: Map<string, DecisionRecord>): string[] {
  const problems = [
    ...linkProblems(record, records, 'supersedes'),
    ...linkProblems(record, records, 'superseded_by'),
  ]
  if (record.fields.status === 'superseded' && listOf(record.fields.superseded_by).length === 0) {
    problems.push('a superseded record must name the record that replaced it in "superseded_by"')
  }
  return problems
}

/** Whether a record's anchors and evidence are checked here: always, unless it is pending and untouched. */
function isCheckedHere(record: DecisionRecord, touched: ReadonlySet<string>): boolean {
  return folderOf(record) !== 'pending' || touched.has(record.file)
}

/**
 * Every problem with `records`, as `<file>: <problem>` lines; an empty list means they all hold.
 * `touched` holds the files of the records this branch's changes touch: a pending record's anchors
 * and evidence are checked only when it is among them.
 */
export function checkRecords(
  records: DecisionRecord[],
  repo: RepoReader,
  touched: ReadonlySet<string> = new Set(),
  folders: readonly string[] = FOLDERS
): string[] {
  const byId = new Map(records.map((record) => [record.id, record]))
  const seenIds = new Set<string>()
  return records.flatMap((record) => {
    const problems = [
      ...(seenIds.has(record.id) ? [`number ${record.id} is used by another record`] : []),
      ...frontMatterProblems(record, folders),
      ...(isCheckedHere(record, touched)
        ? [...anchorProblems(record, repo), ...evidenceProblems(record, repo), ...sourceProblems(record, repo)]
        : []),
      ...supersessionProblems(record, byId),
    ]
    seenIds.add(record.id)
    return problems.map((problem) => `${record.file}: ${problem}`)
  })
}

/** Pending records not checked here, because this branch does not touch their code. */
export function pendingSkipped(records: DecisionRecord[], touched: ReadonlySet<string>): DecisionRecord[] {
  return records.filter((record) => !isCheckedHere(record, touched))
}

/** Pending records whose anchors and evidence all resolve in `repo`: in main's code, ready to confirm. */
export function readyToConfirm(records: DecisionRecord[], repo: RepoReader): DecisionRecord[] {
  return records.filter(
    (record) =>
      folderOf(record) === 'pending' &&
      anchorProblems(record, repo).length === 0 &&
      evidenceProblems(record, repo).length === 0
  )
}

/** Records past their `review_by` date (YYYY-MM-DD) on `today`. */
export function overdueRecords(records: DecisionRecord[], today: string): DecisionRecord[] {
  return records.filter((record) => {
    const reviewBy = record.fields.review_by
    return typeof reviewBy === 'string' && record.fields.status !== 'superseded' && reviewBy < today
  })
}

/** Live records with an anchor in one of `files`: the decisions a change to those files may affect. */
export function recordsTouchedBy(records: DecisionRecord[], files: string[]): DecisionRecord[] {
  const changed = new Set(files)
  return records.filter(
    (record) =>
      record.fields.status !== 'superseded' &&
      listOf(record.fields.anchors).some((anchor) => changed.has(parseAnchor(anchor).file))
  )
}
