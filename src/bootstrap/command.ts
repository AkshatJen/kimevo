/**
 * `kime bootstrap`: the one-time condensing of a repo's knowledge, done by any coding agent.
 *
 *   kime bootstrap [--only rules,decisions,ontology]
 *                           gather the sources into `.kime/bootstrap/` (sources.json and BRIEF.md);
 *                           then an agent follows BRIEF.md to draft the chosen parts
 *   kime bootstrap check    check what the agent drafted for those parts
 *
 * Nothing drafted is used until a person accepts it (`kime rules accept`, `kime decisions accept`,
 * `kime ontology accept`).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Kime } from '../config'
import { checkDrafts, nextNumber, readDrafts } from '../decisions/drafts'
import { loadStructure } from '../graph/structure'
import { checkOntologyDrafts, loadDrafts } from '../ontology/drafts'
import { RULES_DRAFT, rulesProblems } from '../rules/command'
import { gather, type Sources } from './gather'

export const BOOTSTRAP_DIR = 'bootstrap'
export const PARTS = ['rules', 'decisions', 'ontology'] as const
export type Part = (typeof PARTS)[number]

/** What the agent works from: the indexed docs and configs, and for the ontology a summary of the code graph. */
export type BootstrapSources = Sources & {
  parts: Part[]
  graph?: {
    packages: { name: string; dir: string }[]
    tables: { name: string; columns: string[] }[]
    operations: { name: string; kind: string }[]
  }
}

function rulesSection(kime: Kime, sources: Sources): string[] {
  const instructionList = sources.instructions.map((doc) => `\`${doc.path}\``).join(', ') || 'none found'
  return [
    `Draft \`.kime/${RULES_DRAFT}\``,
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
  ]
}

function decisionsSection(kime: Kime, next: string): string[] {
  return [
    `Draft up to ${kime.config.bootstrap.maxDrafts} decision records in \`.kime/decisions/drafts/\``,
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
  ]
}

function ontologySection(kime: Kime): string[] {
  return [
    'Draft the ontology in `.kime/ontology/drafts/`',
    '',
    '- Same layout and format as the live ontology (`.kime/ontology/README.md`): one file per entity in',
    '  `drafts/entities/<id>.yaml`, actors in `drafts/actors.yaml`, integrations in `drafts/integrations.yaml`.',
    `- At most ${kime.config.bootstrap.maxEntities} entities, the most central to the domain first, plus the actors and`,
    '  integrations they need. Skip ids already in the live ontology (`.kime/ontology/`).',
    '- Definitions, aliases and terms to avoid come from the glossaries and docs; cite them in `sources`.',
    '  Keep each definition to one sentence: it is inlined into every agent\'s context.',
    '- Anchor each entity to the code that holds it, and set `stored_in` to its tables. `sources.json`',
    '  lists the tables, API operations and packages (`graph`); `kime q <table or operation>` and',
    '  `kime impact <file>` show where things are in the code.',
    '- Lifecycles come from the code: status values and state machines, with the code\'s own names for',
    '  states and transitions. Anchor each transition to where the code enforces it, and list as its',
    '  actors only those the code allows. Leave out any state or transition the code does not show.',
  ]
}

/** The task an agent follows to draft the chosen parts. */
export function brief(kime: Kime, sources: BootstrapSources, next: string): string {
  const parts = sources.parts
  const lines = [
    '# Kime bootstrap brief',
    '',
    'Condense this repo\'s knowledge into files coding agents keep in context. Work only from the',
    'sources indexed in `.kime/bootstrap/sources.json` (instruction files, docs biggest first, tool',
    `configs${sources.graph ? ', and a summary of the code graph' : ''}) and the code itself; read each file's text`,
    'yourself. Do not edit any file outside `.kime/`.',
    '',
    '- Use only those sources: not your memory, earlier conversations or other context. If you know',
    '  something relevant that no source says, tell the user instead of writing it down.',
    '- A doc that marks itself superseded, outdated or work in progress is not a source. Where docs',
    '  contradict each other or the code, do not settle it yourself: leave the point out and list the',
    '  conflict for the user.',
  ]
  const sections: string[][] = [
    ...(parts.includes('rules') ? [rulesSection(kime, sources)] : []),
    ...(parts.includes('decisions') ? [decisionsSection(kime, next)] : []),
    ...(parts.includes('ontology') ? [ontologySection(kime)] : []),
  ]
  const review = [
    ...(parts.includes('rules') ? [`\`.kime/${RULES_DRAFT}\`, then \`kime rules accept\``] : []),
    ...(parts.includes('decisions') ? ['each draft record, then `kime decisions accept <number>` or `reject <number>`'] : []),
    ...(parts.includes('ontology') ? ['each drafted ontology entry, then `kime ontology accept <id>` (or `--all`) or `reject <id>`'] : []),
  ]
  sections.push([
    'Check, then hand over',
    '',
    '- Run `kime bootstrap check` until it passes.',
    '- Tell the user what you drafted, what you left out, the conflicts you found between sources, and',
    `  that nothing is used until they review it: ${review.join('; ')}.`,
    ...(kime.config.visibility === 'local' ? ['- `.kime/` is private to this machine: never mention it in commits, PRs or tracked files.'] : []),
  ])
  sections.forEach((section, index) => {
    lines.push('', `## ${index + 1}. ${section[0]}`, ...section.slice(1))
  })
  return `${lines.join('\n')}\n`
}

function sourcesFile(kime: Kime): string {
  return path.join(kime.kimeDir, BOOTSTRAP_DIR, 'sources.json')
}

export function gatherSources(kime: Kime, parts: Part[]): BootstrapSources {
  const sources: BootstrapSources = { ...gather(kime.repoRoot, kime.config.visibility), parts }
  if (parts.includes('ontology')) {
    const structure = loadStructure(kime)
    sources.graph = {
      packages: structure.packages,
      tables: structure.tables.map((table) => ({ name: table.name, columns: table.columns })),
      operations: structure.operations.map((operation) => ({ name: operation.name, kind: operation.kind })),
    }
  }
  return sources
}

function gatherCommand(kime: Kime, parts: Part[]): number {
  const sources = gatherSources(kime, parts)
  const dir = path.join(kime.kimeDir, BOOTSTRAP_DIR)
  mkdirSync(dir, { recursive: true })
  writeFileSync(sourcesFile(kime), `${JSON.stringify(sources, null, 2)}\n`)
  writeFileSync(path.join(dir, 'BRIEF.md'), brief(kime, sources, nextNumber(kime)))
  const lines = (docs: { lines: number }[]): number => docs.reduce((sum, doc) => sum + doc.lines, 0)
  console.log(`Gathered for ${parts.join(', ')} into ${dir}:`)
  console.log(`  ${sources.instructions.length} instruction file(s), ${lines(sources.instructions)} lines`)
  console.log(`  ${sources.docs.length} doc(s), ${lines(sources.docs)} lines`)
  console.log(`  ${sources.enforced.length} tool config(s)`)
  if (sources.graph) {
    console.log(`  code graph: ${sources.graph.tables.length} tables, ${sources.graph.operations.length} API operations, ${sources.graph.packages.length} packages`)
  }
  console.log('\nNext: have your coding agent follow .kime/bootstrap/BRIEF.md (in Claude Code: the kime-bootstrap skill).')
  return 0
}

/** The parts the last `kime bootstrap` asked for; all of them when it recorded none. */
function lastParts(kime: Kime): Part[] {
  const file = sourcesFile(kime)
  if (!existsSync(file)) {
    return [...PARTS]
  }
  const parts = (JSON.parse(readFileSync(file, 'utf8')) as { parts?: Part[] }).parts
  return parts && parts.length > 0 ? parts : [...PARTS]
}

export function checkProblems(kime: Kime, parts: Part[]): string[] {
  return [
    ...(parts.includes('rules') ? rulesProblems(kime, RULES_DRAFT) : []),
    ...(parts.includes('decisions') ? checkDrafts(kime) : []),
    ...(parts.includes('ontology') ? checkOntologyDrafts(kime) : []),
  ]
}

function checkCommand(kime: Kime): number {
  const parts = lastParts(kime)
  const problems = checkProblems(kime, parts)
  if (problems.length > 0) {
    console.error(`${problems.length} problem(s) in the bootstrap drafts:`)
    for (const problem of problems) {
      console.error(`- ${problem}`)
    }
    return 1
  }
  const drafted: string[] = []
  const next: string[] = []
  if (parts.includes('rules')) {
    drafted.push(`.kime/${RULES_DRAFT}`)
    next.push('kime rules accept')
  }
  if (parts.includes('decisions')) {
    drafted.push(`${readDrafts(kime).length} draft record(s)`)
    next.push('kime decisions accept <number>   (or reject <number>)')
  }
  if (parts.includes('ontology')) {
    const drafts = loadDrafts(kime)
    drafted.push(`${drafts.entities.length} entities, ${drafts.actors.length} actors and ${drafts.integrations.length} integrations drafted`)
    next.push('kime ontology accept <id> | --all   (or reject <id>)')
  }
  console.log(`${drafted.join('; ')}: all check out. Review them, then:`)
  for (const each of next) {
    console.log(`  ${each}`)
  }
  return 0
}

/** `kime bootstrap [--only parts] | check`; returns the exit code. */
export function bootstrapCommand(kime: Kime, args: string[]): number {
  if (args[0] === 'check') {
    return checkCommand(kime)
  }
  const onlyAt = args.indexOf('--only')
  if (args.length > 0 && onlyAt === -1) {
    console.error('kime bootstrap: run it alone (or with --only rules,decisions,ontology) to gather, or "check" to check the drafts')
    return 1
  }
  const parts = onlyAt === -1 ? [...PARTS] : (args[onlyAt + 1] ?? '').split(',').map((part) => part.trim())
  const unknown = parts.filter((part) => !(PARTS as readonly string[]).includes(part))
  if (unknown.length > 0 || parts.length === 0) {
    console.error(`kime bootstrap --only: unknown part ${unknown.join(', ') || '(none)'}; parts: ${PARTS.join(', ')}`)
    return 1
  }
  return gatherCommand(kime, parts as Part[])
}
