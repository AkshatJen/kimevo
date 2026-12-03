/**
 * Claude Code SessionStart + UserPromptSubmit hook: keeps the decision records in step with code
 * that arrives from elsewhere (pull, merge, rebase, checkout, a new worktree).
 *
 * - Remembers the HEAD it last checked, per checkout (in the git dir). When HEAD is unchanged it
 *   does nothing more, so it is nearly free on every prompt.
 * - When HEAD has moved, it checks every record and lists those anchored to files that changed
 *   between the old and the new HEAD, and the pending records whose work has now reached main.
 *   Its stdout reaches Claude as context, with the instruction to review those records first.
 * - KIMEVO_SKIP_VERIFY=1 turns it off for a session.
 */

import type { Kimevo } from '../config'
import { runCheck, touchedLines } from '../decisions/check'
import { ontologyProblems, touchedOntologyLines } from '../ontology/command'
import { git, refExists } from '../git'
import type { HookResult } from './stop'
import { isSkipped, readState, writeState } from './shared'

const LAST_HEAD = 'kimevo-decisions-head'

export function headMoveHook(kimevo: Kimevo): HookResult {
  if (isSkipped('KIMEVO_SKIP_VERIFY')) {
    return { code: 0 }
  }
  const root = kimevo.repoRoot
  let head: string
  try {
    head = git(root, ['rev-parse', 'HEAD']).trim()
  } catch {
    return { code: 0 } // no commits yet
  }
  const old = readState(kimevo.stateDir, LAST_HEAD)
  if (old === head) {
    return { code: 0 }
  }

  const touched =
    old !== undefined && refExists(root, old)
      ? (() => {
          const files = git(root, ['diff', '--name-only', old, head]).split('\n').filter((file) => file !== '')
          return [...touchedLines(kimevo, files), ...touchedOntologyLines(kimevo, files)]
        })()
      : []
  const report = runCheck(kimevo, { changed: false })
  writeState(kimevo.stateDir, LAST_HEAD, head)

  const ontologyErrors = ontologyProblems(kimevo)
  if (touched.length === 0 && report.ready.length === 0 && report.errors.length === 0 && ontologyErrors.length === 0) {
    return { code: 0 }
  }
  const lines = [
    `Decision records: HEAD moved${old ? ` from ${old.slice(0, 9)}` : ''} to ${head.slice(0, 9)} (pull, merge, rebase or checkout).`,
  ]
  if (touched.length > 0) {
    lines.push('Code that came in changes files these records and ontology entries are anchored to:', ...touched)
  }
  if (report.ready.length > 0) {
    lines.push(
      'Pending records whose work is now on main: confirm each still holds, then move it from',
      'decisions/pending/ to decisions/confirmed/ (and set status: accepted if it was proposed):',
      ...report.ready.map((record) => `- ${record.file}: ${record.title}`)
    )
  }
  if (report.errors.length > 0) {
    lines.push('`kimevo decisions check` now fails:', ...report.errors.map((error) => `- ${error}`))
  }
  if (ontologyErrors.length > 0) {
    lines.push('`kimevo ontology check` now fails:', ...ontologyErrors.map((error) => `- ${error}`))
  }
  lines.push(
    '',
    "Before the user's request, tell the user in one line, then review each record above against",
    'the new code: leave it if it still holds, update anchors, evidence or wording that drifted, or',
    'supersede it if the decision was reversed (format in the decisions README). Run',
    '`kimevo decisions check` until it passes. If the user asks for something urgent, do that first',
    'and say the review is pending.'
  )
  return { code: 0, stdout: lines.join('\n') }
}
