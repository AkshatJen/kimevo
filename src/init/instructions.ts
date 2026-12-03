/**
 * The instructions agents read: one canonical text in `.kime/AGENTS.md`, and short pointers to it
 * in each agent's own instructions file.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { KimeConfig } from '../config'
import { loadOntology } from '../ontology/model'
import { glossary } from '../ontology/query'
import { embeddable } from '../rules/rules'

export type Agent = 'claude' | 'agents-md'
export const AGENTS: Agent[] = ['claude', 'agents-md']

/** What is inlined into the instructions besides Kime's own text. */
export type Inlined = {
  /** The accepted `.kime/RULES.md`. */
  rules?: string
  /** The ontology's term table. */
  glossary?: string
}

/** The rules and glossary of the `.kime/` folder at `kimeDir`, for the instructions. */
export function inlinedFrom(kimeDir: string): Inlined {
  const rulesFile = path.join(kimeDir, 'RULES.md')
  return {
    rules: existsSync(rulesFile) ? readFileSync(rulesFile, 'utf8') : undefined,
    glossary: glossary(loadOntology(kimeDir)),
  }
}

/**
 * The canonical instructions, for the managed section of `.kime/AGENTS.md`. The accepted rules and
 * the ontology's term table are inlined, so every agent has them in context.
 */
export function canonicalInstructions(config: KimeConfig, agents: Agent[], inlined: Inlined = {}): string {
  const lines = [
    '# Kime: this repo\'s knowledge for coding agents',
    '',
    'This repo keeps what agents need to know on disk in `.kime/`, checked against the code by the',
    '`kime` CLI. Read it instead of re-deriving it from the code.',
    '',
  ]
  const { rules, glossary: terms } = inlined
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
  if (terms !== undefined && terms.trim() !== '') {
    lines.push(
      '## Domain terms',
      '',
      'From `.kime/ontology/`. Use these names in prose; `kime q <term>` gives a term\'s code, tables,',
      'lifecycle (states, transitions, who may trigger them) and the decisions about it.',
      '',
      terms,
      ''
    )
  }
  lines.push(
    '## Before changing code',
    '',
    '- `.kime/decisions/` holds decision records: why the code is the way it is. `confirmed/` holds',
    '  on main; `pending/` is for work not merged yet. `drafts/`, `.kime/RULES.draft.md` and',
    '  `.kime/ontology/drafts/` are unreviewed drafts: do not rely on them.',
    '- `kime impact <file | path#symbol>` shows what a change reaches: the tests to re-run, the API',
    '  operations, tables, ontology entries and decision records involved; `kime impact --changed` does',
    '  it for the whole branch.',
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
