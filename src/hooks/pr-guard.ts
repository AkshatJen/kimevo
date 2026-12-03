/**
 * Claude Code PreToolUse hook on Write/Edit/MultiEdit: denies an edit that would take this branch
 * past the PR size limit or into a second domain (rules in size.ts, limits in `.kimevo/config.json`).
 * KIMEVO_SKIP_PR_SIZE=1 turns it off for a session. Fails open: if the check breaks, the edit goes ahead.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo } from '../config'
import { branchNumstat, repoRoot } from '../git'
import { changedLines, editLines, judge, numstatFiles, sizeRules, type ToolInput } from '../size'
import type { HookResult } from './stop'
import { isSkipped, parseJson } from './shared'

const NEXT_STEP =
  'Do not work around this (no shell writes, no splitting the edit). Stop and tell the user this PR has reached its limit; ' +
  'propose the next PR of the stack (its own branch, based on this one) for the remaining work. ' +
  'The user can set KIMEVO_SKIP_PR_SIZE=1 for the session to turn the limit off.'

/** The nearest folder of `file` that exists. */
function nearestDir(file: string): string {
  let dir = path.dirname(file)
  while (!existsSync(dir) && path.dirname(dir) !== dir) {
    dir = path.dirname(dir)
  }
  return dir
}

/** `file` with symlinks resolved, even when it (or some of its folders) does not exist yet. */
function realPath(file: string): string {
  const dir = nearestDir(file)
  return path.join(realpathSync(dir), path.relative(dir, file))
}

export function prGuardHook(kimevo: Kimevo, input: string): HookResult {
  if (isSkipped('KIMEVO_SKIP_PR_SIZE')) {
    return { code: 0 }
  }
  const hook = parseJson<{ tool_name: string; tool_input: ToolInput; cwd: string }>(input)
  const toolName = hook.tool_name ?? ''
  const toolInput = hook.tool_input ?? {}
  if (!['Write', 'Edit', 'MultiEdit'].includes(toolName) || toolInput.file_path === undefined) {
    return { code: 0 }
  }
  const absolute = realPath(path.resolve(hook.cwd ?? process.cwd(), toolInput.file_path))
  const top = repoRoot(nearestDir(absolute))
  if (top === undefined || realpathSync(top) !== realpathSync(kimevo.repoRoot)) {
    return { code: 0 } // outside this checkout: not part of this PR
  }
  const file = path.relative(realpathSync(top), absolute).split(path.sep).join('/')
  if (file.startsWith('..') || kimevo.config.ignoredPaths.some((prefix) => file.startsWith(prefix))) {
    return { code: 0 }
  }
  const rules = sizeRules(kimevo.config)
  const numstat = branchNumstat(kimevo.repoRoot, kimevo.config.baseRefs)
  const current = existsSync(absolute) ? readFileSync(absolute, 'utf8') : undefined
  const verdict = judge(
    { lines: changedLines(numstat, rules), files: numstatFiles(numstat) },
    file,
    editLines(toolName, toolInput, current),
    rules
  )
  if (verdict.allow) {
    return { code: 0 }
  }
  return {
    code: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `${verdict.reason} ${NEXT_STEP}`,
      },
    }),
  }
}
