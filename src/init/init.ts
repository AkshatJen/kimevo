/**
 * `kimevo init`: sets a repo up for Kimevo. It detects what it can, takes the rest from flags, never
 * prompts, and is safe to re-run: it never touches `.kimevo/config.json` or decision records once they
 * exist, and refreshes only what Kimevo owns (its marked sections, its hook entries, missing files).
 *
 *   kimevo init [--local | --tracked] [--agents claude,agents-md] [--base <ref>] [--dry-run]
 *
 * local (default): `.kimevo/` lives in the main checkout, git-ignored through `.git/info/exclude`;
 *   Claude reads it through `CLAUDE.local.md`, hooks go in `.claude/settings.local.json`.
 * tracked: `.kimevo/` is committed; pointers go in `CLAUDE.md` / `AGENTS.md`, hooks in `.claude/settings.json`.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { DEFAULTS, type KimevoConfig, merge, type Visibility } from '../config'
import { git, gitCommonDir, repoRoot } from '../git'
import { detect, initialConfig } from './detect'
import { AGENTS, type Agent, agentsMdPointer, canonicalInstructions, claudePointer, inlinedFrom } from './instructions'
import { HASH, MARKDOWN, readSection, removeSection, upsertSection } from './sections'
import { hasAnyKimevoHook, type Settings, withKimevoHooks, withoutKimevoHooks } from './settings'

export const TEMPLATES = path.resolve(__dirname, '..', '..', 'templates')
/** Heads the format docs Kimevo owns. */
export const MANAGED_DOC = '<!-- managed by `kimevo init`: rewritten on every run, so edits here are lost -->'

export type InitOptions = { visibility?: Visibility; agents?: Agent[]; base?: string }

/** `after: undefined` deletes the file: Kimevo's section was all it held. */
export type Change = { file: string; before: string | undefined; after: string | undefined }

export type InitPlan = {
  /** The checkout `.kimevo/` goes in. */
  target: string
  visibility: Visibility
  changes: Change[]
  notes: string[]
  errors: string[]
}

function read(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

function isTracked(root: string, file: string): boolean {
  try {
    return git(root, ['ls-files', '--', file]).trim() !== ''
  } catch {
    return false
  }
}

/** Whether a rule other than Kimevo's own exclude section ignores `file`. */
function isIgnoredByOthers(root: string, file: string): boolean {
  let source: string
  try {
    source = git(root, ['check-ignore', '-v', file]).split(':')[0] ?? ''
  } catch {
    return false
  }
  const ownExclude = path.join(gitCommonDir(root), 'info', 'exclude')
  const isOwn =
    path.resolve(root, source) === ownExclude && (read(ownExclude) ?? '').includes(HASH.start)
  return !isOwn
}

/** Splits `--base origin/develop` into remote and branch. */
function parseBase(base: string): { remote: string | undefined; branch: string } {
  const slash = base.indexOf('/')
  return slash === -1 ? { remote: undefined, branch: base } : { remote: base.slice(0, slash), branch: base.slice(slash + 1) }
}

export function planInit(cwd: string, options: InitOptions): InitPlan {
  const root = repoRoot(cwd)
  if (root === undefined) {
    return { target: cwd, visibility: 'local', changes: [], notes: [], errors: ['not inside a git repository'] }
  }
  const mainCheckout = path.dirname(gitCommonDir(root))
  const existing = [path.join(root, '.kimevo'), path.join(mainCheckout, '.kimevo')].find((dir) =>
    existsSync(path.join(dir, 'config.json'))
  )
  const existingText = existing === undefined ? undefined : read(path.join(existing, 'config.json'))
  let existingConfig: Record<string, unknown> | undefined
  try {
    existingConfig = existingText === undefined ? undefined : (JSON.parse(existingText) as Record<string, unknown>)
  } catch {
    return { target: root, visibility: 'local', changes: [], notes: [], errors: [`${existing}/config.json is not valid JSON; fix it and re-run`] }
  }

  const errors: string[] = []
  const notes: string[] = []
  const configured = existingConfig?.visibility as Visibility | undefined
  const visibility: Visibility = configured ?? options.visibility ?? 'local'
  if (configured !== undefined && options.visibility !== undefined && options.visibility !== configured) {
    errors.push(
      `.kimevo/config.json says visibility "${configured}"; to switch, set "visibility": "${options.visibility}" there and re-run kimevo init`
    )
  }
  const target = visibility === 'local' ? mainCheckout : root
  if (visibility === 'local' && isTracked(target, '.kimevo')) {
    errors.push('.kimevo/ is tracked by git, so it cannot be local; use --tracked, or untrack it first')
  }
  if (visibility === 'tracked' && isIgnoredByOthers(target, '.kimevo/config.json')) {
    errors.push('.kimevo/ is git-ignored by a rule outside Kimevo, so it cannot be tracked; remove that rule first')
  }
  if (target !== root) {
    notes.push(`Local mode: .kimevo/ goes in the main checkout (${target}); worktrees inside it pick it up, others do not.`)
  }

  // On a re-run without --agents, keep the agents the repo was set up for (their pointers say).
  const hasPointer = (file: string): boolean => readSection(read(path.join(target, file)) ?? '', MARKDOWN) !== undefined
  const setUpFor: Agent[] = [
    ...(hasPointer('CLAUDE.local.md') || hasPointer('CLAUDE.md') ? (['claude'] as const) : []),
    ...(hasPointer('AGENTS.md') ? (['agents-md'] as const) : []),
  ]
  const agents = options.agents ?? (existingConfig !== undefined && setUpFor.length > 0 ? setUpFor : AGENTS)
  const changes: Change[] = []
  const put = (relative: string, after: string, base = target): void => {
    const file = path.isAbsolute(relative) ? relative : path.join(base, relative)
    changes.push({ file, before: read(file), after })
  }
  const editSection = (relative: string, body: string | undefined, markers = MARKDOWN): void => {
    const file = path.isAbsolute(relative) ? relative : path.join(target, relative)
    const before = read(file)
    if (body !== undefined) {
      put(file, upsertSection(before ?? '', body, markers))
    } else if (before !== undefined) {
      const rest = removeSection(before, markers)
      changes.push({ file, before, after: rest.trim() === '' ? undefined : rest })
    }
  }
  const editSettings = (relative: string, wanted: boolean): void => {
    const file = path.join(target, relative)
    const before = read(file)
    if (before === undefined && !wanted) {
      return
    }
    let settings: Settings
    try {
      settings = before === undefined ? {} : (JSON.parse(before) as Settings)
    } catch {
      errors.push(`${relative} is not valid JSON; fix it and re-run`)
      return
    }
    if (!wanted && !hasAnyKimevoHook(settings)) {
      return
    }
    const after = wanted ? withKimevoHooks(settings) : withoutKimevoHooks(settings)
    if (!wanted && Object.keys(after).length === 0) {
      changes.push({ file, before, after: undefined })
      return
    }
    put(file, `${JSON.stringify(after, null, 2)}\n`)
  }

  // Config: written once, then the user's.
  const detected = detect(target)
  let config: KimevoConfig
  if (existingConfig === undefined) {
    const initial = initialConfig(detected, visibility)
    if (options.base !== undefined) {
      const { remote, branch } = parseBase(options.base)
      initial.baseRefs = remote ? [options.base, branch] : [branch]
      initial.mainRefs = remote ? [branch, options.base] : [branch]
    }
    put('.kimevo/config.json', `${JSON.stringify(initial, null, 2)}\n`)
    config = merge(DEFAULTS, initial)
    notes.push(
      detected.node
        ? `Node project (${detected.node.packageManager}${detected.node.workspaces ? ', workspaces' : ''}); verify runs package.json scripts${detected.node.scripts.length > 0 ? `: ${detected.node.scripts.join(', ')}` : ''}.`
        : 'No package.json: fill in verify.full (and codeFiles for your language) in .kimevo/config.json.'
    )
    notes.push(`Branch base: ${(initial.baseRefs as string[]).join(' or ')}.`)
  } else {
    config = merge(DEFAULTS, existingConfig)
    if (options.base !== undefined) {
      notes.push('--base ignored: .kimevo/config.json exists; edit baseRefs and mainRefs there.')
    }
  }

  // The format docs are Kimevo's: rewritten to the current version on every run. The records and the
  // ontology itself are never touched. TEMPLATE.md has no header: agents copy it into records.
  const template = (relative: string): string => readFileSync(path.join(TEMPLATES, relative), 'utf8')
  put('.kimevo/decisions/README.md', `${MANAGED_DOC}\n\n${template('decisions/README.md')}`)
  put('.kimevo/decisions/TEMPLATE.md', template('decisions/TEMPLATE.md'))
  put('.kimevo/ontology/README.md', `${MANAGED_DOC}\n\n${template('ontology/README.md')}`)
  if (!existsSync(path.join(target, '.kimevo', 'ontology', 'entities'))) {
    put('.kimevo/ontology/entities/.gitkeep', '')
  }
  for (const folder of ['confirmed', 'pending']) {
    if (!existsSync(path.join(target, '.kimevo', 'decisions', folder))) {
      put(`.kimevo/decisions/${folder}/.gitkeep`, '')
    }
  }

  // Canonical instructions, and each agent's pointer to them.
  editSection('.kimevo/AGENTS.md', canonicalInstructions(config, agents, inlinedFrom(path.join(target, '.kimevo'))))
  const wantsClaude = agents.includes('claude')
  const claudeFile = visibility === 'local' ? 'CLAUDE.local.md' : 'CLAUDE.md'
  const otherClaudeFile = visibility === 'local' ? 'CLAUDE.md' : 'CLAUDE.local.md'
  editSection(claudeFile, wantsClaude ? claudePointer() : undefined)
  editSection(otherClaudeFile, undefined)
  const settingsFile = visibility === 'local' ? '.claude/settings.local.json' : '.claude/settings.json'
  const otherSettingsFile = visibility === 'local' ? '.claude/settings.json' : '.claude/settings.local.json'
  editSettings(settingsFile, wantsClaude)
  editSettings(otherSettingsFile, false)

  let agentsMdLocal = false
  if (agents.includes('agents-md')) {
    if (visibility === 'local' && isTracked(target, 'AGENTS.md')) {
      notes.push(
        'AGENTS.md is tracked, so local mode leaves it alone: agents other than Claude will not find .kimevo/ until you point them at .kimevo/AGENTS.md yourself.'
      )
    } else {
      editSection('AGENTS.md', agentsMdPointer())
      agentsMdLocal = visibility === 'local'
    }
  } else if (visibility === 'tracked' || !isTracked(target, 'AGENTS.md')) {
    editSection('AGENTS.md', undefined)
  }

  // Local mode: ignore Kimevo's files through the repo's own, untracked exclude file.
  const exclude = path.join(gitCommonDir(target), 'info', 'exclude')
  if (visibility === 'local') {
    const entries = ['/.kimevo/', ...(wantsClaude ? ['/CLAUDE.local.md', '/.claude/settings.local.json'] : []), ...(agentsMdLocal ? ['/AGENTS.md'] : [])]
    editSection(exclude, entries.join('\n'), HASH)
    editSection('.kimevo/.gitignore', undefined, HASH)
  } else {
    editSection(exclude, undefined, HASH)
    // Bootstrap's scratch folder is never committed, for anyone who clones the repo.
    editSection('.kimevo/.gitignore', 'bootstrap/', HASH)
  }

  return {
    target,
    visibility,
    changes: changes.filter((change) => change.before !== change.after),
    notes,
    errors,
  }
}

export function applyPlan(plan: InitPlan): void {
  for (const change of plan.changes) {
    if (change.after === undefined) {
      rmSync(change.file, { force: true })
      continue
    }
    mkdirSync(path.dirname(change.file), { recursive: true })
    writeFileSync(change.file, change.after)
  }
}

const INIT_FLAGS = ['--local', '--tracked', '--agents', '--base', '--dry-run']
const INIT_USAGE = 'usage: kimevo init [--local|--tracked] [--agents claude,agents-md] [--base <ref>] [--dry-run]'

function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}

/** `kimevo init`; returns the exit code. */
export function initCommand(args: string[], cwd: string = process.cwd()): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(INIT_USAGE)
    return 0
  }
  const strange = args.filter((arg, index) => arg.startsWith('-') ? !INIT_FLAGS.includes(arg) : !['--agents', '--base'].includes(args[index - 1] ?? ''))
  if (strange.length > 0) {
    console.error(`kimevo init: unknown argument ${strange.join(' ')}\n\n${INIT_USAGE}`)
    return 1
  }
  if (args.includes('--local') && args.includes('--tracked')) {
    console.error('kimevo init: pass --local or --tracked, not both')
    return 1
  }
  const agentsArg = flagValue(args, '--agents')
  const agents = agentsArg?.split(',').map((agent) => agent.trim()) as Agent[] | undefined
  const unknown = (agents ?? []).filter((agent) => !AGENTS.includes(agent))
  if (unknown.length > 0) {
    console.error(`kimevo init: unknown agent ${unknown.join(', ')}; known: ${AGENTS.join(', ')}`)
    return 1
  }
  const plan = planInit(cwd, {
    visibility: args.includes('--tracked') ? 'tracked' : args.includes('--local') ? 'local' : undefined,
    agents,
    base: flagValue(args, '--base'),
  })
  if (plan.errors.length > 0) {
    for (const error of plan.errors) {
      console.error(`kimevo init: ${error}`)
    }
    return 1
  }
  const isDryRun = args.includes('--dry-run')
  console.log(`kimevo init (${plan.visibility}) in ${plan.target}${isDryRun ? ' (dry run: nothing written)' : ''}`)
  for (const change of plan.changes) {
    const verb = change.after === undefined ? 'delete' : change.before === undefined ? 'create' : 'update'
    console.log(`  ${verb}  ${path.relative(plan.target, change.file)}`)
  }
  if (plan.changes.length === 0) {
    console.log('  nothing to change: already set up')
  }
  for (const note of plan.notes) {
    console.log(`note: ${note}`)
  }
  if (!isDryRun) {
    applyPlan(plan)
    console.log('Next: kimevo doctor')
  }
  return 0
}
