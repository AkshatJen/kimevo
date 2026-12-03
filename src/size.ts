/**
 * Keeps a branch to one small, single-domain PR, so it is quick to review:
 *
 * - size: changed lines on the branch (committed or not, plus untracked files), leaving out files
 *   nobody reviews line by line. Above `size.warn` verify warns; above `size.max` it fails, and the
 *   edit guard (a PreToolUse hook) denies the edit that would cross it.
 * - domain: the area of the repo a file belongs to (`size.domains`). The edit guard denies an edit
 *   that would bring a second domain into the branch. Files of no domain (docs, root config) go
 *   with whatever domain the PR is about.
 */

import type { KimevoConfig } from './config'

export type SizeRules = {
  warn: number
  max: number
  excluded: RegExp
  domains: [prefix: string, domain: string][]
}

/** `size.excluded`, plus `ignoredPaths` (`.kimevo/`, `.claude/`): knowledge and agent files are not code to review. */
export function sizeRules(config: KimevoConfig): SizeRules {
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const ignored = config.ignoredPaths.map((prefix) => `^${escape(prefix)}`)
  return { ...config.size, excluded: new RegExp([config.size.excluded, ...ignored].filter((part) => part !== '').join('|')) }
}

export function domainOf(file: string, rules: SizeRules): string | undefined {
  if (/\.md$/i.test(file) || rules.excluded.test(file)) {
    return undefined
  }
  return rules.domains.find(([prefix]) => file.startsWith(prefix))?.[1]
}

/** Sum of added and removed lines in `git diff --numstat` output, leaving out excluded files. */
export function changedLines(numstat: string, rules: SizeRules): number {
  let total = 0
  for (const line of numstat.split('\n')) {
    const [added = '-', removed = '-', file = ''] = line.split('\t')
    if (added !== '-' && file !== '' && !rules.excluded.test(file)) {
      total += Number(added) + Number(removed)
    }
  }
  return total
}

/** The files named in `git diff --numstat` output. */
export function numstatFiles(numstat: string): string[] {
  return numstat
    .split('\n')
    .map((line) => line.split('\t')[2] ?? '')
    .filter((file) => file !== '')
}

/** Lines a change from `before` to `after` adds plus removes, counting each line as a whole. */
export function lineDelta(before: string, after: string): number {
  const counts = new Map<string, number>()
  for (const line of before === '' ? [] : before.split('\n')) {
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  let added = 0
  for (const line of after === '' ? [] : after.split('\n')) {
    const left = counts.get(line) ?? 0
    if (left > 0) {
      counts.set(line, left - 1)
    } else {
      added++
    }
  }
  let removed = 0
  for (const left of counts.values()) {
    removed += left
  }
  return added + removed
}

export type ToolInput = {
  file_path?: string
  content?: string
  old_string?: string
  new_string?: string
  edits?: { old_string?: string; new_string?: string }[]
}

/** About how many lines an edit tool call adds plus removes. */
export function editLines(toolName: string, input: ToolInput, currentText: string | undefined): number {
  if (toolName === 'Write') {
    return lineDelta(currentText ?? '', input.content ?? '')
  }
  if (toolName === 'Edit') {
    return lineDelta(input.old_string ?? '', input.new_string ?? '')
  }
  if (toolName === 'MultiEdit') {
    return (input.edits ?? []).reduce(
      (sum, edit) => sum + lineDelta(edit.old_string ?? '', edit.new_string ?? ''),
      0
    )
  }
  return 0
}

export type Verdict = { allow: true } | { allow: false; reason: string }

/** Whether an edit to `file` changing `editLineCount` lines keeps the branch one small, single-domain PR. */
export function judge(
  branch: { lines: number; files: string[] },
  file: string,
  editLineCount: number,
  rules: SizeRules
): Verdict {
  const counted = rules.excluded.test(file) ? 0 : editLineCount
  const after = branch.lines + counted
  if (rules.max > 0 && counted > 0 && after > rules.max) {
    return {
      allow: false,
      reason:
        `PR size limit: this branch has ${branch.lines} changed lines and this edit adds about ${counted}, ` +
        `past the ${rules.max}-line limit for one PR.`,
    }
  }
  const domain = domainOf(file, rules)
  const domains = new Set(
    branch.files.map((each) => domainOf(each, rules)).filter((each): each is string => each !== undefined)
  )
  if (domain !== undefined && domains.size > 0 && !domains.has(domain)) {
    return {
      allow: false,
      reason:
        `PR domain limit: this branch changes ${[...domains].join(', ')}; ` +
        `${file} is in ${domain}. One PR covers one domain.`,
    }
  }
  return { allow: true }
}

/** verify's verdict on the branch's size: a failure past `max`, a warning past `warn`, else nothing. */
export function sizeVerdict(lines: number, rules: SizeRules): { failed: boolean; message: string } | undefined {
  if (rules.max > 0 && lines > rules.max) {
    return {
      failed: true,
      message: `FAIL  size: ${lines} changed lines, past the ${rules.max}-line PR limit; split into stacked PRs of about ${rules.warn} lines each`,
    }
  }
  if (rules.warn > 0 && lines > rules.warn) {
    return {
      failed: false,
      message: `WARN  size: ${lines} changed lines; above about ${rules.warn}, reviews miss more; consider splitting`,
    }
  }
  return undefined
}
