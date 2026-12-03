/**
 *   kimevo rules check [--draft]   check `.kimevo/RULES.md` (or the draft): cap, and every rule's citations
 *   kimevo rules accept            check `.kimevo/RULES.draft.md`, make it RULES.md, and inline it into
 *                                `.kimevo/AGENTS.md` (by re-running `kimevo init`'s refresh)
 */

import { existsSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo } from '../config'
import { diskReader } from '../decisions/check'
import { applyPlan, planInit } from '../init/init'
import { checkRules } from './rules'

export const RULES = 'RULES.md'
export const RULES_DRAFT = 'RULES.draft.md'

/** Problems with one rules file, or a single problem when it does not exist. */
export function rulesProblems(kimevo: Kimevo, name: string): string[] {
  const file = path.join(kimevo.kimevoDir, name)
  const label = `.kimevo/${name}`
  if (!existsSync(file)) {
    return [`${label} does not exist`]
  }
  return checkRules(label, readFileSync(file, 'utf8'), diskReader(kimevo.repoRoot), kimevo.config.rules.maxLines)
}

function report(problems: string[], ok: string): number {
  if (problems.length === 0) {
    console.log(ok)
    return 0
  }
  console.error(`${problems.length} problem(s):`)
  for (const problem of problems) {
    console.error(`- ${problem}`)
  }
  return 1
}

/** `kimevo rules <check|accept>`; returns the exit code. */
export function rulesCommand(kimevo: Kimevo, sub: string | undefined, args: string[]): number {
  if (sub === 'check') {
    const name = args.includes('--draft') ? RULES_DRAFT : RULES
    return report(rulesProblems(kimevo, name), `.kimevo/${name}: every rule cites a source that resolves.`)
  }
  if (sub === 'accept') {
    const problems = rulesProblems(kimevo, RULES_DRAFT)
    if (problems.length > 0) {
      return report(problems, '')
    }
    renameSync(path.join(kimevo.kimevoDir, RULES_DRAFT), path.join(kimevo.kimevoDir, RULES))
    const plan = planInit(kimevo.repoRoot, {})
    if (plan.errors.length > 0) {
      return report(plan.errors, '')
    }
    applyPlan(plan)
    console.log('accepted .kimevo/RULES.draft.md -> .kimevo/RULES.md, and inlined it into .kimevo/AGENTS.md')
    return 0
  }
  console.error('kimevo rules: use "check [--draft]" or "accept"')
  return 1
}
