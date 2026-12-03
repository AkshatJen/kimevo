/**
 * Where Kimevo keeps a repo's knowledge, and the repo's settings for it.
 *
 * Knowledge lives in a `.kimevo/` folder at the repo root. It is either tracked (one per checkout) or
 * local and git-ignored, in which case only the main checkout has it and every worktree uses that
 * one. So `.kimevo/` is looked for in the checkout first, then in the main checkout.
 * `KIMEVO_DIR` overrides both.
 *
 * Settings come from `.kimevo/config.json`, merged over DEFAULTS.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { gitCommonDir, gitDir, repoRoot } from './git'

/** One command a check runs. `{files}` in `command` expands to the changed files it applies to. */
export type StepConfig = {
  name: string
  command: string[]
  /** Folder to run in, relative to the repo root. Defaults to the project (or the repo root). */
  cwd?: string
  /** Run only when a changed file starts with one of these prefixes. */
  when?: string[]
}

/** Checks too slow or too demanding for every run (they need a database, say); run with `--with <name>`. */
export type SuiteConfig = {
  steps: StepConfig[]
  /** Changed files under these prefixes make the suite worth running; verify says so when it is not run. */
  affects?: string[]
}

export type Visibility = 'local' | 'tracked'

export type KimevoConfig = {
  /**
   * local: `.kimevo/` is private and git-ignored (only the main checkout has it); agents must never
   * mention it in commits or PRs. tracked: `.kimevo/` is committed and shared with the team.
   */
  visibility: Visibility
  /** Refs a branch is diffed against (the first that resolves): "this branch's changes". */
  baseRefs: string[]
  /** Refs whose code makes a pending decision record ready to confirm. */
  mainRefs: string[]
  /** Regex of files that count as code: their changes trigger verify. */
  codeFiles: string
  packageManager: 'npm' | 'pnpm' | 'yarn'
  /** Path prefixes of local tooling that never count as part of a change. */
  ignoredPaths: string[]
  verify: {
    /** Every check, as CI runs them. Empty: the root package.json's typecheck, lint and test scripts. */
    full: StepConfig[]
    /**
     * Steps for the changed files of one project (a folder with a package.json; '' is the repo
     * root), replacing the steps derived from its package.json scripts.
     */
    projects: Record<string, StepConfig[]>
    suites: Record<string, SuiteConfig>
  }
  rules: {
    /** Most lines `.kimevo/RULES.md` may have: the rules are condensed, not copied. */
    maxLines: number
  }
  bootstrap: {
    /** Most seed decision records one bootstrap may draft. */
    maxDrafts: number
    /** Most entities one bootstrap may draft into the ontology. */
    maxEntities: number
  }
  ontology: {
    /** Most lines the ontology's term table may take in `.kimevo/AGENTS.md`. */
    maxGlossaryLines: number
    /** Names an entry's `only:` may use (tenants, editions, deployments); empty means `only:` is not used. */
    variants: string[]
  }
  graph: {
    /** Globs of the .sql files tables come from. Empty: a `schema.sql` if tracked, else every tracked .sql file. */
    sql: string[]
    /** Globs of test files. */
    tests: string[]
  }
  size: {
    /** Changed lines above which verify warns. */
    warn: number
    /** Changed lines above which verify fails and the edit guard denies edits. 0 turns it off. */
    max: number
    /** Regex of files nobody reviews line by line; they do not count toward the size. */
    excluded: string
    /** Path prefix → domain; the first match wins. A branch may change one domain. Empty: no domain rule. */
    domains: [prefix: string, domain: string][]
  }
}

export const DEFAULTS: KimevoConfig = {
  visibility: 'local',
  baseRefs: ['origin/main', 'main'],
  mainRefs: ['main', 'origin/main'],
  codeFiles: '\\.(ts|tsx|js|jsx|mjs|cjs)$',
  packageManager: 'npm',
  ignoredPaths: ['.claude/', '.kimevo/'],
  verify: { full: [], projects: {}, suites: {} },
  rules: { maxLines: 150 },
  bootstrap: { maxDrafts: 15, maxEntities: 20 },
  ontology: { maxGlossaryLines: 80, variants: [] },
  graph: {
    sql: [],
    tests: ['**/*.test.*', '**/*.spec.*', '**/__test__/**', '**/__tests__/**', 'tests/**', 'test/**'],
  },
  size: {
    warn: 400,
    max: 600,
    excluded: '(^|/)(package-lock\\.json|pnpm-lock\\.yaml|yarn\\.lock)$|(^|/)generated/',
    domains: [],
  },
}

export type Kimevo = {
  /** The checkout whose code is checked: the one Kimevo runs in. */
  repoRoot: string
  /** The `.kimevo/` folder in use (maybe the main checkout's). */
  kimevoDir: string
  decisionsDir: string
  /** Where hooks keep their state: this checkout's git dir. */
  stateDir: string
  config: KimevoConfig
}

/** Merges `override` over `base`: objects key by key, anything else replaced whole. */
export function merge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : override) as T
  }
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    result[key] = merge((base as Record<string, unknown>)[key], value)
  }
  return result as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The `.kimevo/` folder for the checkout at `root`, or undefined when the repo has none. */
export function findKimevoDir(root: string): string | undefined {
  if (process.env.KIMEVO_DIR) {
    return path.resolve(process.env.KIMEVO_DIR)
  }
  const candidates = [path.join(root, '.kimevo'), path.join(path.dirname(gitCommonDir(root)), '.kimevo')]
  return candidates.find((dir) => existsSync(path.join(dir, 'config.json')))
}

export function loadConfig(kimevoDir: string): KimevoConfig {
  const file = path.join(kimevoDir, 'config.json')
  if (!existsSync(file)) {
    return DEFAULTS
  }
  try {
    return merge(DEFAULTS, JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`)
  }
}

/** Kimevo for the checkout at `cwd`, or undefined when it is not a git repo or has no `.kimevo/`. */
export function load(cwd: string = process.cwd()): Kimevo | undefined {
  const root = repoRoot(cwd)
  if (root === undefined) {
    return undefined
  }
  const kimevoDir = findKimevoDir(root)
  if (kimevoDir === undefined) {
    return undefined
  }
  return {
    repoRoot: root,
    kimevoDir,
    decisionsDir: path.join(kimevoDir, 'decisions'),
    stateDir: gitDir(root),
    config: loadConfig(kimevoDir),
  }
}

/** Like `load`, but explains and exits when there is nothing to load. */
export function loadOrExit(cwd: string = process.cwd()): Kimevo {
  const kimevo = load(cwd)
  if (kimevo === undefined) {
    console.error(
      'kimevo: no .kimevo/config.json in this checkout or its main checkout (set KIMEVO_DIR to point at one).'
    )
    process.exit(1)
  }
  return kimevo
}
