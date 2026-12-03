/**
 * Claude Code Stop hook: before Claude ends a turn that changed code, run `kime verify --changed`
 * against the checkout Claude works in. If it fails, exit 2 so Claude sees the failures and keeps
 * working instead of calling the work done.
 *
 * - Runs only when the branch's code (committed or not, plus untracked files) differs from the
 *   last state that passed, so a turn that only answered a question costs nothing.
 * - Blocks at most once per stop: when Claude stops again after a block (`stop_hook_active`), the
 *   hook lets it, so a failure Claude cannot fix ends with Claude saying so, not in a loop.
 * - Once verify passes, if the change touches code a decision record or an ontology entry is anchored to, it blocks once
 *   more and lists those records, so Claude rereads each and confirms, updates or supersedes it.
 *   It asks again only when the anchored code changes again.
 * - KIME_SKIP_VERIFY=1 turns it off for a session.
 */

import { spawnSync } from 'node:child_process'

import type { Kime } from '../config'
import { touchedLines } from '../decisions/check'
import { touchedOntologyLines } from '../ontology/command'
import { branchBase, git } from '../git'
import { fingerprint, isSkipped, parseJson, readState, readStdin, selfCommand, writeState } from './shared'

const PASSED = 'kime-verify-passed'
const REVIEWED = 'kime-decisions-reviewed'

export type HookResult = { code: number; stdout?: string; stderr?: string }

/** Every file this branch changes, deleted ones included (a deleted file can break an anchor). */
function allChanged(root: string, base: string): string[] {
  const diffed = git(root, ['diff', '--name-only', base]).split('\n')
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']).split('\n')
  return [...new Set([...diffed, ...untracked].filter((file) => file !== ''))].sort()
}

/** Blocks once per state of the anchored code, listing the records it touches, so Claude reviews them. */
function reviewDecisions(kime: Kime, base: string): HookResult {
  const changed = allChanged(kime.repoRoot, base)
  const touched = [...touchedLines(kime, changed), ...touchedOntologyLines(kime, changed)]
  if (touched.length === 0) {
    return { code: 0 }
  }
  const anchoredFiles = changed.filter(
    (file) => touchedLines(kime, [file]).length > 0 || touchedOntologyLines(kime, [file]).length > 0
  )
  const state = fingerprint(kime.repoRoot, base, anchoredFiles, touched.join('\n'))
  if (readState(kime.stateDir, REVIEWED) === state) {
    return { code: 0 }
  }
  writeState(kime.stateDir, REVIEWED, state)
  return {
    code: 2,
    stderr: [
      'This branch changes code that these decision records and ontology entries are anchored to:',
      ...touched,
      '',
      'Before ending the turn, read each record and check it against the code as it is now:',
      '- still holds: leave it, and say so in one line per record;',
      '- details drifted (anchors, evidence, wording): update it;',
      '- the decision is reversed: write a new record that supersedes it (see the decisions README).',
      'Tell the user which records the change revisits.',
    ].join('\n'),
  }
}

export function stopHook(kime: Kime, input: string): HookResult {
  if (isSkipped('KIME_SKIP_VERIFY') || parseJson<{ stop_hook_active: boolean }>(input).stop_hook_active === true) {
    return { code: 0 }
  }
  const { repoRoot: root, config } = kime
  const base = branchBase(root, config.baseRefs)
  const code = new RegExp(config.codeFiles)
  const changedCode = allChanged(root, base).filter((file) => code.test(file))
  if (changedCode.length === 0) {
    return { code: 0 }
  }

  const state = fingerprint(root, base, changedCode)
  if (readState(kime.stateDir, PASSED) === state) {
    return reviewDecisions(kime, base)
  }

  const [node = 'node', ...cli] = selfCommand()
  const result = spawnSync(node, [...cli, 'verify', '--changed'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (result.status === 0) {
    writeState(kime.stateDir, PASSED, state)
    return reviewDecisions(kime, base)
  }
  const log = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const summaryAt = log.lastIndexOf('=== verify summary')
  return {
    code: 2,
    stderr: [
      '`kime verify --changed` failed on this branch\'s changes. Fix the failures before ending the turn.',
      'If a failure is not caused by your change, say so to the user instead of hiding it.',
      '',
      summaryAt === -1 ? '' : log.slice(summaryAt).trimEnd(),
      '',
      '--- last 80 lines of output ---',
      log.trimEnd().split('\n').slice(-80).join('\n'),
    ].join('\n'),
  }
}

export function runStopHook(kime: Kime): HookResult {
  return stopHook(kime, readStdin())
}
