/**
 * The instructions agents read: one canonical text in `.kime/AGENTS.md`, and short pointers to it
 * in each agent's own instructions file.
 */

import type { KimeConfig } from '../config'
import { embeddable } from '../rules/rules'

export type Agent = 'claude' | 'agents-md'
export const AGENTS: Agent[] = ['claude', 'agents-md']

/**
 * The canonical instructions, for the managed section of `.kime/AGENTS.md`. `rules` is the text of
 * the accepted `.kime/RULES.md`, inlined so every agent has the rules in context.
 */
export function canonicalInstructions(config: KimeConfig, agents: Agent[], rules?: string): string {
  const lines = [
    '# Kime: this repo\'s knowledge for coding agents',
    '',
    'This repo keeps what agents need to know on disk in `.kime/`, checked against the code by the',
    '`kime` CLI. Read it instead of re-deriving it from the code.',
    '',
  ]
  if (rules !== undefined && rules.trim() !== '') {
    lines.push(
      '## Rules',
      '',
      'Condensed from the repo\'s own docs and tool configs (`.kime/RULES.md`); each rule cites its source.',
      '',
      embeddable(rules),
      ''
    )
  }
  lines.push(
    '## Before changing code',
    '',
    '- `.kime/decisions/` holds decision records: why the code is the way it is. `confirmed/` holds',
    '  on main; `pending/` is for work not merged yet. `drafts/` and `.kime/RULES.draft.md` are',
    '  unreviewed drafts: do not rely on them.',
    '- List the records anchored to files you will change: `printf \'%s\\n\' <paths> | kime decisions touched`.',
    '  Read them and keep to them, or tell the user which record the change revisits and why.',
    '',
    '## Before calling work done',
    '',
    '- Run `kime verify --changed` and fix the failures. If a failure is not caused by your change,',
    '  say so; never hide it.',
    '- When verify lists a suite as NOT RUN and the change can affect it, run',
    '  `kime verify --with <suite>`, or say that you could not.',
    '- Never say a change works without the output that shows it. Say what you did not run.',
    '',
    '## Decision records',
    '',
    '- When a non-obvious choice is made or reversed, write or supersede a record. The format is in',
    '  `.kime/decisions/README.md`; new records go in `pending/`.',
    '- State only what a source supports; write "Not recorded" rather than guess.',
    '- Run `kime decisions check` after editing records.',
    '',
    '## Size of a change',
    '',
    `- Keep a PR to about ${config.size.warn} changed lines; propose a stack of PRs for larger work, each passing alone.`,
    ''
  )
  if (config.visibility === 'local') {
    lines.push(
      '## Privacy',
      '',
      '- `.kime/` and the `kime` tooling are private to this machine. Never mention them, or any',
      '  decision record, in commits, PRs, PR comments or any file git tracks.',
      ''
    )
  } else {
    lines.push(
      '## Citing records',
      '',
      '- Records are shared with the team. Where one explains a change, cite it by path in the PR',
      '  (e.g. `.kime/decisions/confirmed/0001-title.md`).',
      ''
    )
  }
  if (agents.includes('claude')) {
    lines.push(
      'Claude Code runs `kime verify --changed` and the decision checks itself, through hooks. Other',
      'agents run them as above.'
    )
  }
  return lines.join('\n')
}

/** The pointer section in Claude's instructions file: an import, which Claude Code resolves. */
export function claudePointer(): string {
  return '@.kime/AGENTS.md'
}
/** The pointer section in AGENTS.md, for agents without imports. */
export function agentsMdPointer(): string {
  return 'Read `.kime/AGENTS.md` before starting work: it says where this repo\'s knowledge is and which checks to run.'
}
