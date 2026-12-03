/**
 * `kimevo bootstrap`: the one-time condensing of a repo's knowledge, done by any coding agent.
 *
 *   kimevo bootstrap [--only rules,decisions,ontology]
 *                           gather the sources into `.kimevo/bootstrap/` (sources.json and BRIEF.md);
 *                           then an agent follows BRIEF.md to draft the chosen parts
 *   kimevo bootstrap check    check what the agent drafted for those parts
 *
 * Nothing drafted is used until a person accepts it (`kimevo rules accept`, `kimevo decisions accept`,
 * `kimevo ontology accept`).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo } from '../config'
import { checkDrafts, nextNumber, readDrafts } from '../decisions/drafts'
import { loadStructure } from '../graph/structure'
import { checkOntologyDrafts, draftsDir, loadDrafts } from '../ontology/drafts'
import { emptyListFiles, ONTOLOGY_DIR, ONTOLOGY_DRAFTS } from '../ontology/model'
import { RULES_DRAFT, rulesProblems } from '../rules/command'
import { citationProblem, parseRules } from '../rules/rules'
import { fullSteps } from '../verify'
import { gather, type Sources } from './gather'

export const BOOTSTRAP_DIR = 'bootstrap'
/** Where the agent says why a part produced nothing: `## <part>` and a reason. */
export const SKIPPED = 'SKIPPED.md'
/** Where the agent lists docs the code contradicts, for the user to settle. A review aid, never inlined. */
export const CONFLICTS = 'CONFLICTS.md'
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

function rulesSection(kimevo: Kimevo, sources: Sources): string[] {
  const instructionList = sources.instructions.map((doc) => `\`${doc.path}\``).join(', ') || 'none found'
  return [
    `Draft \`.kimevo/${RULES_DRAFT}\``,
    '',
    `- Short imperative bullets (\`- \`), grouped under \`## Topic\` headings; at most ${kimevo.config.rules.maxLines} lines in all.`,
    '- Keep what an agent must follow when changing code here: conventions, constraints, workflow,',
    '  where things go, what never to do. Leave out setup steps, history, and what the code makes obvious.',
    '- Every bullet cites where it comes from: `(source: path#Heading)` for a doc, and',
    '  `(enforced: path#setting)` for a tool config that enforces it, where `setting` is text copied',
    '  from that file as written: the setting itself (`package.json#"test": "vitest run"`,',
    '  `tsconfig.json#"strict": true`). The heading may be its text, as written, or its GitHub slug',
    '  (`#rules-for-new-code`); a doc with no fitting heading is cited by path alone. A bullet may',
    '  carry several citations. When a doc states a rule and a tool also enforces it, cite both.',
    '  The check proves only that citations resolve, not that they support the bullet: cite only what does.',
    '- A rule a tool already enforces is one short bullet citing that config, not a restatement of it.',
    '- Behaviour no doc states but the code holds and a test pins (a filter, a fail-safe) may be a rule',
    '  too: cite the code as `(source: path#symbol)` and the test file as `(source: path)`. Never restate',
    '  what reading the code makes obvious.',
    '- Never invent a rule. Instruction files come first.',
    `- Instruction files: ${instructionList}.`,
  ]
}

function decisionsSection(kimevo: Kimevo, next: string): string[] {
  return [
    `Draft up to ${kimevo.config.bootstrap.maxDrafts} decision records in \`.kimevo/decisions/drafts/\``,
    '',
    '- Only choices whose reasons a source states: an alternative rejected, a constraint, an incident.',
    '  A code comment that gives the reason is a source: cite it in `sources` as `path#symbol`. A choice',
    '  the code makes without saying why (a comment that only says what it does) is a rule, not a decision.',
    '  Most valuable first: decisions a change could silently break.',
    `- Copy \`.kimevo/decisions/TEMPLATE.md\`; the format is in \`.kimevo/decisions/README.md\`. Number them from`,
    `  ${next} upward (\`${next}-kebab-case-title.md\`), with \`status: proposed\`.`,
    '- Anchors must name real files and symbols; evidence must name real tests, a parameterised one',
    '  (`it.each`) by its title as written, placeholders included (`hides it in the %s view`). Cite the',
    '  doc and heading each comes from in `sources`, as `path#Heading` (checked like a rule citation).',
    '  Write "Not recorded" for any reason the sources do not give.',
    '- `decided:` is the date a source states, or the date of a commit that clearly made the choice',
    '  (its message or diff says so). Otherwise `unknown`: the commit that added a doc dates the doc,',
    '  not the decision. Never guess a date.',
    '- Skip decisions an existing record in `confirmed/` or `pending/` already covers.',
  ]
}

function ontologySection(kimevo: Kimevo): string[] {
  return [
    'Draft the ontology in `.kimevo/ontology/drafts/`',
    '',
    '- Same layout and format as the live ontology (`.kimevo/ontology/README.md`): one file per entity in',
    '  `drafts/entities/<id>.yaml`, actors in `drafts/actors.yaml`, integrations in `drafts/integrations.yaml`.',
    `- At most ${kimevo.config.bootstrap.maxEntities} entities, the most central to the domain first, plus the actors and`,
    '  integrations they need. Skip ids already in the live ontology (`.kimevo/ontology/`).',
    '- Definitions, aliases and terms to avoid come from the glossaries and docs; cite them in `sources`.',
    '  Keep each definition to one sentence: it is inlined into every agent\'s context.',
    '- Anchor each entity to the code that holds it, and set `stored_in` to its tables. `sources.json`',
    '  lists the tables, API operations and packages (`graph`); `kimevo q <table or operation>` and',
    '  `kimevo impact <file>` show where things are in the code.',
    '- Lifecycles come from the code: status values and state machines, with the code\'s own names for',
    '  states and transitions. Anchor each transition to where the code enforces it, and list as its',
    '  actors only those the code allows. Leave out any state or transition the code does not show.',
    '- An entity whose states the code never changes (read-only or seeded data) keeps its states with',
    '  `transitions: []`: do not invent transitions or actors to fill it in.',
    '- A value that only a schema, a type or seed data defines is still a state the code shows: anchor',
    '  it where it is defined. Other spellings the code accepts for it go in its `aliases`.',
    '- With no actors or integrations to draft, leave `actors.yaml` / `integrations.yaml` out.',
  ]
}

/** The task an agent follows to draft the chosen parts. */
export function brief(kimevo: Kimevo, sources: BootstrapSources, next: string): string {
  const parts = sources.parts
  const lines = [
    '# Kimevo bootstrap brief',
    '',
    'Condense this repo\'s knowledge into files coding agents keep in context. Work only from the',
    'sources indexed in `.kimevo/bootstrap/sources.json` (instruction files, docs biggest first, tool',
    `configs${sources.graph ? ', and a summary of the code graph' : ''}) and the code itself; read each file's text`,
    'yourself. Do not edit any file outside `.kimevo/`. You may run `kimevo verify` (the repo\'s own checks:',
    `${verifyList(kimevo)}) to confirm what the code does; tell the user about any file they create or change.`,
    '',
    '- Use only those sources: not your memory, earlier conversations or other context. If you know',
    '  something relevant that no source says, tell the user instead of writing it down.',
    '- A doc that marks itself superseded, outdated or work in progress is not a source. A doc that only',
    '  hints it may be stale ("not re-read since …") is still one, but name it to the user as possibly stale.',
    '- Where docs contradict each other or the code, do not settle it yourself: leave the point out of',
    `  the drafts and list it in \`.kimevo/${BOOTSTRAP_DIR}/${CONFLICTS}\`, one bullet each: what each side says,`,
    '  citing both sides, `(doc: path#Heading)` and `(code: path#symbol)` (or two `doc:`s). The check resolves them.',
    `- A part that yields nothing the sources support is fine: say why under \`## <part>\` in`,
    `  \`.kimevo/${BOOTSTRAP_DIR}/${SKIPPED}\` (parts: ${parts.join(', ')}), or the check fails.`,
  ]
  const sections: string[][] = [
    ...(parts.includes('rules') ? [rulesSection(kimevo, sources)] : []),
    ...(parts.includes('decisions') ? [decisionsSection(kimevo, next)] : []),
    ...(parts.includes('ontology') ? [ontologySection(kimevo)] : []),
  ]
  const review = [
    ...(parts.includes('rules') ? [`\`.kimevo/${RULES_DRAFT}\`, then \`kimevo rules accept\``] : []),
    ...(parts.includes('decisions') ? ['each draft record, then `kimevo decisions accept <number>` or `reject <number>`'] : []),
    ...(parts.includes('ontology') ? ['each drafted ontology entry, then `kimevo ontology accept <id>` (or `--all`) or `reject <id>`'] : []),
  ]
  sections.push([
    'Check, then hand over',
    '',
    '- Run `kimevo bootstrap check` until it passes.',
    `- Tell the user what you drafted, what you left out, the conflicts (\`${CONFLICTS}\`) to settle, and`,
    `  that nothing is used until they review it: ${review.join('; ')}.`,
    ...(kimevo.config.visibility === 'local' ? ['- `.kimevo/` is private to this machine: never mention it in commits, PRs or tracked files.'] : []),
  ])
  sections.forEach((section, index) => {
    lines.push('', `## ${index + 1}. ${section[0]}`, ...section.slice(1))
  })
  return `${lines.join('\n')}\n`
}

function sourcesFile(kimevo: Kimevo): string {
  return path.join(kimevo.kimevoDir, BOOTSTRAP_DIR, 'sources.json')
}

export function gatherSources(kimevo: Kimevo, parts: Part[]): BootstrapSources {
  const sources: BootstrapSources = { ...gather(kimevo.repoRoot, kimevo.config.visibility), parts }
  if (parts.includes('ontology')) {
    const structure = loadStructure(kimevo)
    sources.graph = {
      packages: structure.packages,
      tables: structure.tables.map((table) => ({ name: table.name, columns: table.columns })),
      operations: structure.operations.map((operation) => ({ name: operation.name, kind: operation.kind })),
    }
  }
  return sources
}

function gatherCommand(kimevo: Kimevo, parts: Part[]): number {
  const sources = gatherSources(kimevo, parts)
  const dir = path.join(kimevo.kimevoDir, BOOTSTRAP_DIR)
  mkdirSync(dir, { recursive: true })
  writeFileSync(sourcesFile(kimevo), `${JSON.stringify(sources, null, 2)}\n`)
  writeFileSync(path.join(dir, 'BRIEF.md'), brief(kimevo, sources, nextNumber(kimevo)))
  const lines = (docs: { lines: number }[]): number => docs.reduce((sum, doc) => sum + doc.lines, 0)
  console.log(`Gathered for ${parts.join(', ')} into ${dir}:`)
  console.log(`  ${sources.instructions.length} instruction file(s), ${lines(sources.instructions)} lines`)
  console.log(`  ${sources.docs.length} doc(s), ${lines(sources.docs)} lines`)
  console.log(`  ${sources.enforced.length} tool config(s)`)
  if (sources.graph) {
    console.log(`  code graph: ${sources.graph.tables.length} tables, ${sources.graph.operations.length} API operations, ${sources.graph.packages.length} packages`)
  }
  console.log('\nNext: have your coding agent follow .kimevo/bootstrap/BRIEF.md (in Claude Code: the kimevo-bootstrap skill).')
  return 0
}

/** The parts the last `kimevo bootstrap` asked for; all of them when it recorded none. */
function lastParts(kimevo: Kimevo): Part[] {
  const file = sourcesFile(kimevo)
  if (!existsSync(file)) {
    return [...PARTS]
  }
  const parts = (JSON.parse(readFileSync(file, 'utf8')) as { parts?: Part[] }).parts
  return parts && parts.length > 0 ? parts : [...PARTS]
}

/** The steps `kimevo verify` runs, named for the brief. */
function verifyList(kimevo: Kimevo): string {
  const steps = fullSteps(kimevo.repoRoot, kimevo.config).map((step) => step.name)
  return steps.length > 0 ? steps.join(', ') : 'none configured'
}

/** Problems with `CONFLICTS.md`: each bullet cites two sides, `doc:` / `code:`, that resolve. */
export function conflictProblems(kimevo: Kimevo): string[] {
  const file = path.join(kimevo.kimevoDir, BOOTSTRAP_DIR, CONFLICTS)
  if (!existsSync(file)) {
    return []
  }
  const label = `.kimevo/${BOOTSTRAP_DIR}/${CONFLICTS}`
  const repo = { exists: (each: string) => existsSync(path.join(kimevo.repoRoot, each)), read: (each: string) => readFileSync(path.join(kimevo.repoRoot, each), 'utf8') }
  return parseRules(readFileSync(file, 'utf8'), ['doc', 'code']).flatMap((conflict) => [
    ...(conflict.citations.length < 2 ? [`${label}:${conflict.line}: cite both sides, (doc: path#Heading) and (code: path#symbol)`] : []),
    ...conflict.citations.flatMap((citation) => {
      const problem = citationProblem(citation.ref, repo)
      return problem === undefined ? [] : [`${label}:${conflict.line}: ${citation.kind} ${citation.ref}: ${problem}`]
    }),
  ])
}

/** The parts `SKIPPED.md` gives a reason for: a `## <part>` heading followed by some text. */
export function skippedParts(kimevo: Kimevo): Part[] {
  const file = path.join(kimevo.kimevoDir, BOOTSTRAP_DIR, SKIPPED)
  if (!existsSync(file)) {
    return []
  }
  const sections = readFileSync(file, 'utf8').split(/^##\s+/m).slice(1)
  return sections
    .map((section) => {
      const [heading = '', ...body] = section.split('\n')
      return { part: heading.trim().toLowerCase(), reason: body.join('\n').trim() }
    })
    .filter((each) => each.reason !== '' && (PARTS as readonly string[]).includes(each.part))
    .map((each) => each.part as Part)
}

/** Whether a part produced any drafts. */
function drafted(kimevo: Kimevo, part: Part): boolean {
  if (part === 'rules') {
    return existsSync(path.join(kimevo.kimevoDir, RULES_DRAFT))
  }
  if (part === 'decisions') {
    return readDrafts(kimevo).length > 0
  }
  const drafts = loadDrafts(kimevo)
  return drafts.entities.length + drafts.actors.length + drafts.integrations.length > 0
}

export function checkProblems(kimevo: Kimevo, parts: Part[]): string[] {
  const skipped = skippedParts(kimevo)
  const empty = parts.filter((part) => !drafted(kimevo, part))
  return [
    ...empty
      .filter((part) => !skipped.includes(part))
      .map((part) => `${part}: nothing drafted; draft it, or say why under "## ${part}" in .kimevo/${BOOTSTRAP_DIR}/${SKIPPED}`),
    ...(parts.includes('rules') && !empty.includes('rules') ? rulesProblems(kimevo, RULES_DRAFT) : []),
    ...(parts.includes('decisions') ? checkDrafts(kimevo) : []),
    ...(parts.includes('ontology') ? checkOntologyDrafts(kimevo) : []),
    ...conflictProblems(kimevo),
  ]
}

function checkCommand(kimevo: Kimevo): number {
  const parts = lastParts(kimevo)
  if (parts.includes('ontology')) {
    for (const name of emptyListFiles(draftsDir(kimevo))) {
      console.warn(`warning: .kimevo/${ONTOLOGY_DIR}/${ONTOLOGY_DRAFTS}/${name} is empty; delete it`)
    }
  }
  const problems = checkProblems(kimevo, parts)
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
    drafted.push(`.kimevo/${RULES_DRAFT}`)
    next.push('kimevo rules accept')
  }
  if (parts.includes('decisions')) {
    drafted.push(`${readDrafts(kimevo).length} draft record(s)`)
    next.push('kimevo decisions accept <number>   (or reject <number>)')
  }
  if (parts.includes('ontology')) {
    const drafts = loadDrafts(kimevo)
    drafted.push(`${drafts.entities.length} entities, ${drafts.actors.length} actors and ${drafts.integrations.length} integrations drafted`)
    next.push('kimevo ontology accept <id> | --all   (or reject <id>)')
  }
  console.log(`${drafted.join('; ')}: all check out. Review them, then:`)
  for (const each of next) {
    console.log(`  ${each}`)
  }
  const conflicts = path.join(kimevo.kimevoDir, BOOTSTRAP_DIR, CONFLICTS)
  if (existsSync(conflicts)) {
    const count = parseRules(readFileSync(conflicts, 'utf8'), ['doc', 'code']).length
    console.log(`\n${count} conflict(s) between docs and code to settle: .kimevo/${BOOTSTRAP_DIR}/${CONFLICTS}`)
  }
  return 0
}

/** `kimevo bootstrap [--only parts] | check`; returns the exit code. */
export function bootstrapCommand(kimevo: Kimevo, args: string[]): number {
  if (args[0] === 'check') {
    return checkCommand(kimevo)
  }
  const onlyAt = args.indexOf('--only')
  if (args.length > 0 && onlyAt === -1) {
    console.error('kimevo bootstrap: run it alone (or with --only rules,decisions,ontology) to gather, or "check" to check the drafts')
    return 1
  }
  const parts = onlyAt === -1 ? [...PARTS] : (args[onlyAt + 1] ?? '').split(',').map((part) => part.trim())
  const unknown = parts.filter((part) => !(PARTS as readonly string[]).includes(part))
  if (unknown.length > 0 || parts.length === 0) {
    console.error(`kimevo bootstrap --only: unknown part ${unknown.join(', ') || '(none)'}; parts: ${PARTS.join(', ')}`)
    return 1
  }
  return gatherCommand(kimevo, parts as Part[])
}
