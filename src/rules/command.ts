/**
 *   kime rules check [--draft]   check `.kime/RULES.md` (or the draft): cap, and every rule's citations
 *   kime rules accept            check `.kime/RULES.draft.md`, make it RULES.md, and inline it into
 *                                `.kime/AGENTS.md` (by re-running `kime init`'s refresh)
 */

import { existsSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'

import type { Kime } from '../config'
import { diskReader } from '../decisions/check'
import { applyPlan, planInit } from '../init/init'
import { checkRules } from './rules'

export const RULES = 'RULES.md'
export const RULES_DRAFT = 'RULES.draft.md'

/** Problems with one rules file, or a single problem when it does not exist. */
export function rulesProblems(kime: Kime, name: string): string[] {
  const file = path.join(kime.kimeDir, name)
  const label = `.kime/${name}`
  if (!existsSync(file)) {
    return [`${label} does not exist`]
  }
  return checkRules(label, readFileSync(file, 'utf8'), diskReader(kime.repoRoot), kime.config.rules.maxLines)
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

/** `kime rules <check|accept>`; returns the exit code. */
export function rulesCommand(kime: Kime, sub: string | undefined, args: string[]): number {
  if (sub === 'check') {
    const name = args.includes('--draft') ? RULES_DRAFT : RULES
    return report(rulesProblems(kime, name), `.kime/${name}: every rule cites a source that resolves.`)
  }
  if (sub === 'accept') {
    const problems = rulesProblems(kime, RULES_DRAFT)
    if (problems.length > 0) {
      return report(problems, '')
    }
    renameSync(path.join(kime.kimeDir, RULES_DRAFT), path.join(kime.kimeDir, RULES))
    const plan = planInit(kime.repoRoot, {})
    if (plan.errors.length > 0) {
      return report(plan.errors, '')
    }
    applyPlan(plan)
    console.log('accepted .kime/RULES.draft.md -> .kime/RULES.md, and inlined it into .kime/AGENTS.md')
    return 0
  }
  console.error('kime rules: use "check [--draft]" or "accept"')
  return 1
}
