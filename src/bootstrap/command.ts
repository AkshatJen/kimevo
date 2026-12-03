/**
 * `kime bootstrap`: the one-time condensing of a repo's knowledge, done by any coding agent.
 *
 *   kime bootstrap          gather the sources into `.kime/bootstrap/` (sources.json and BRIEF.md);
 *                           then an agent follows BRIEF.md to draft the rules and decision records
 *   kime bootstrap check    check what the agent drafted: `.kime/RULES.draft.md` and the drafts
 *
 * Nothing drafted is used until a person accepts it (`kime rules accept`, `kime decisions accept`).
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Kime } from '../config'
import { checkDrafts, nextNumber, readDrafts } from '../decisions/drafts'
import { RULES_DRAFT, rulesProblems } from '../rules/command'
import { gather, type Sources } from './gather'

export const BOOTSTRAP_DIR = 'bootstrap'

/** The task an agent follows to draft the rules and seed decision records. */
export function brief(kime: Kime, sources: Sources, next: string): string {
  const instructionList = sources.instructions.map((doc) => `\`${doc.path}\``).join(', ') || 'none found'
  const lines = [
    '# Kime bootstrap brief',
    '',
    'Condense this repo\'s knowledge into files coding agents keep in context. Work only from the',
    'sources indexed in `.kime/bootstrap/sources.json` (instruction files, docs biggest first, tool',
    'configs); read each file\'s text yourself. Do not edit any file outside `.kime/`.',
    '',
    '- Use only those sources: not your memory, earlier conversations or other context. If you know',
    '  something relevant that no source says, tell the user instead of writing it down.',
    '- A doc that marks itself superseded, outdated or work in progress is not a source. Where docs',
    '  contradict each other or the code, do not settle it yourself: leave the point out and list the',
    '  conflict for the user.',
    '',
    `## 1. Draft \`.kime/${RULES_DRAFT}\``,
    '',
    `- Short imperative bullets (\`- \`), grouped under \`## Topic\` headings; at most ${kime.config.rules.maxLines} lines in all.`,
    '- Keep what an agent must follow when changing code here: conventions, constraints, workflow,',
    '  where things go, what never to do. Leave out setup steps, history, and what the code makes obvious.',
    '- Every bullet cites where it comes from: `(source: path#Heading)` for a doc, `(enforced: path)`',
    '  for a tool config that enforces it. The heading may be its text, as written, or its GitHub slug',
    '  (`#rules-for-new-code`); a file with no fitting heading is cited by path alone. A bullet may',
    '  carry several citations. When a doc states a rule and a tool also enforces it, cite both.',
    '- A rule a tool already enforces is one short bullet citing that config, not a restatement of it.',
    '- Never invent a rule. Instruction files come first.',
    `- Instruction files: ${instructionList}.`,
    '',
    `## 2. Draft up to ${kime.config.bootstrap.maxDrafts} decision records in \`.kime/decisions/drafts/\``,
    '',
    '- Only choices whose reasons a source states: an alternative rejected, a constraint, an incident.',
    '  Most valuable first: decisions a change could silently break.',
    `- Copy \`.kime/decisions/TEMPLATE.md\`; the format is in \`.kime/decisions/README.md\`. Number them from`,
    `  ${next} upward (\`${next}-kebab-case-title.md\`), with \`status: proposed\`.`,
    '- Anchors must name real files and symbols; evidence must name real tests. Cite the doc and',
    '  heading each comes from in `sources`, as `path#Heading` (checked like a rule citation).',
    '  Write "Not recorded" for any reason the sources do not give.',
    '- `decided:` is the date the source states. If it states none, use the date of the commit that',
    '  added the cited section: `git log -S "<a phrase from it>" --format=%as --reverse -- <path> | head -1`.',
    '  Never guess a date.',
    '- Skip decisions an existing record in `confirmed/` or `pending/` already covers.',
    '',
    '## 3. Check, then hand over',
    '',
    '- Run `kime bootstrap check` until it passes.',
    '- Tell the user what you drafted, what you left out, the conflicts you found between sources, and',
    '  that nothing is used until they review it:',
    `  \`.kime/${RULES_DRAFT}\`, then \`kime rules accept\`; each draft, then \`kime decisions accept <number>\``,
    '  or `kime decisions reject <number>`.',
  ]
  if (kime.config.visibility === 'local') {
    lines.push('- `.kime/` is private to this machine: never mention it in commits, PRs or tracked files.')
  }
  return `${lines.join('\n')}\n`
}

function gatherCommand(kime: Kime): number {
  const sources = gather(kime.repoRoot, kime.config.visibility)
  const next = nextNumber(kime)
  const dir = path.join(kime.kimeDir, BOOTSTRAP_DIR)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'sources.json'), `${JSON.stringify(sources, null, 2)}\n`)
  writeFileSync(path.join(dir, 'BRIEF.md'), brief(kime, sources, next))
  const lines = (docs: { lines: number }[]): number => docs.reduce((sum, doc) => sum + doc.lines, 0)
  console.log(`Gathered into ${path.join(dir)}:`)
  console.log(`  ${sources.instructions.length} instruction file(s), ${lines(sources.instructions)} lines`)
  console.log(`  ${sources.docs.length} doc(s), ${lines(sources.docs)} lines`)
  console.log(`  ${sources.enforced.length} tool config(s)`)
  console.log('\nNext: have your coding agent follow .kime/bootstrap/BRIEF.md (in Claude Code: the kime-bootstrap skill).')
  return 0
}

function checkCommand(kime: Kime): number {
  const problems = [...rulesProblems(kime, RULES_DRAFT), ...checkDrafts(kime)]
  if (problems.length > 0) {
    console.error(`${problems.length} problem(s) in the bootstrap drafts:`)
    for (const problem of problems) {
      console.error(`- ${problem}`)
    }
    return 1
  }
  console.log(`.kime/${RULES_DRAFT} and ${readDrafts(kime).length} draft record(s) check out. Review them, then:`)
  console.log('  kime rules accept')
  console.log('  kime decisions accept <number>   (or reject <number>)')
  return 0
}

/** `kime bootstrap [check]`; returns the exit code. */
export function bootstrapCommand(kime: Kime, sub: string | undefined): number {
  if (sub === undefined) {
    return gatherCommand(kime)
  }
  if (sub === 'check') {
    return checkCommand(kime)
  }
  console.error('kime bootstrap: run it alone to gather, or "check" to check the drafts')
  return 1
}
