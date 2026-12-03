/**
 * Runs the checks a change must pass before anyone (a person or an agent) calls it done:
 *
 *   kimevo verify                   every check, across the whole repo (`verify.full`)
 *   kimevo verify --changed         only the projects and tests this branch's changes touch, plus `verify.full`
 *   kimevo verify --with <suite>    also an opt-in suite (`verify.suites`), e.g. integration tests
 *
 * "This branch's changes" are the files that differ from where the branch left its base ref
 * (`baseRefs`), committed or not, plus new untracked files. A project is the nearest folder with a
 * `package.json`. Its steps come from `verify.projects[<folder>]` when set, else from its scripts.
 * The decision records and the ontology are always checked, and the branch's size.
 *
 * Every step runs even when an earlier one fails, so one run shows everything that is broken.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Kimevo, KimevoConfig, StepConfig } from './config'
import { checkCommand } from './decisions/check'
import { branchNumstat, changedFiles } from './git'
import { impactOf } from './graph/impact'
import { ontologyCommand } from './ontology/command'
import { ONTOLOGY_DIR } from './ontology/model'
import { changedLines, sizeRules, sizeVerdict } from './size'

/** A command to spawn, or a check Kimevo runs itself (returning its exit code). */
export type Step = { name: string; cwd: string; command: string[] } | { name: string; run: () => number }

type PackageScripts = Record<string, string | undefined>

/** The repo-relative folder of the nearest `package.json` above `file` ('' for the repo root). */
export function projectOf(file: string, hasPackageJson: (dir: string) => boolean): string {
  let dir = path.posix.dirname(file)
  while (dir !== '.' && dir !== '') {
    if (hasPackageJson(dir)) {
      return dir
    }
    dir = path.posix.dirname(dir)
  }
  return ''
}

function scriptsOf(root: string, project: string): PackageScripts {
  const manifest = path.join(root, project, 'package.json')
  if (!existsSync(manifest)) {
    return {}
  }
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { scripts?: PackageScripts }).scripts ?? {}
}

function run(pm: KimevoConfig['packageManager'], script: string, ...args: string[]): string[] {
  const forwarded = args.length > 0 && pm === 'npm' ? ['--', ...args] : args
  return [pm, 'run', script, ...forwarded]
}

/** Steps from a project's package.json scripts: typecheck it, lint the changed files, run related Jest tests. */
export function stepsFromScripts(
  root: string,
  project: string,
  codeFiles: string[],
  scripts: PackageScripts,
  pm: KimevoConfig['packageManager'] = 'npm'
): Step[] {
  const cwd = path.join(root, project)
  const absolute = codeFiles.map((file) => path.join(root, file))
  const label = project === '' ? 'root' : project
  const steps: Step[] = []
  if (scripts.typecheck) {
    steps.push({ name: `typecheck ${label}`, cwd, command: run(pm, 'typecheck') })
  }
  if (scripts.lint?.startsWith('eslint')) {
    steps.push({
      name: `lint ${label}`,
      cwd,
      command: ['npx', 'eslint', '--max-warnings=0', '--no-warn-ignored', ...absolute],
    })
  } else if (scripts.lint) {
    steps.push({ name: `lint ${label}`, cwd, command: run(pm, 'lint') })
  }
  if (scripts.test?.startsWith('jest')) {
    steps.push({
      name: `test ${label} (related)`,
      cwd,
      command: run(pm, 'test', '--findRelatedTests', ...absolute, '--passWithNoTests', '--coverage=false'),
    })
  } else if (scripts.test) {
    steps.push({ name: `test ${label}`, cwd, command: run(pm, 'test') })
  }
  return steps
}

/**
 * Steps from config: each runs in `cwd` (repo-relative) or the project, only when a changed file
 * matches `when`, with `{files}` expanded to the absolute paths of the changed code files.
 */
export function stepsFromConfig(root: string, project: string, codeFiles: string[], configured: StepConfig[]): Step[] {
  const absolute = codeFiles.map((file) => path.join(root, file))
  return configured
    .filter((step) => step.when === undefined || codeFiles.some((file) => step.when?.some((prefix) => file.startsWith(prefix))))
    .map((step) => ({
      name: step.name,
      cwd: path.join(root, step.cwd ?? project),
      command: step.command.flatMap((arg) => (arg === '{files}' ? absolute : [arg])),
    }))
}

/** The steps that check the changed `files` (repo-relative), project by project. */
export function changedSteps(
  root: string,
  files: string[],
  config: KimevoConfig,
  hasPackageJson: (dir: string) => boolean = (dir) => existsSync(path.join(root, dir, 'package.json')),
  readScripts: (project: string) => PackageScripts = (project) => scriptsOf(root, project)
): Step[] {
  const code = new RegExp(config.codeFiles)
  const byProject = new Map<string, string[]>()
  for (const file of files.filter((each) => code.test(each))) {
    const project = projectOf(file, hasPackageJson)
    byProject.set(project, [...(byProject.get(project) ?? []), file])
  }
  const perProject = [...byProject]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([project, projectFiles]) => {
      const configured = config.verify.projects[project]
      return configured
        ? stepsFromConfig(root, project, projectFiles, configured)
        : stepsFromScripts(root, project, projectFiles, readScripts(project), config.packageManager)
    })
  // `verify.full` steps are the repo's own extra checks (a whole-repo tsc, say): they run whenever
  // code changed, after the per-project steps, unless a step of the same name already ran.
  const codeChanged = [...byProject.values()].flat()
  const extras = codeChanged.length === 0 ? [] : stepsFromConfig(root, '', codeChanged, config.verify.full)
  return [...perProject, ...extras.filter((step) => !perProject.some((each) => each.name === step.name))]
}

/**
 * Every check across the repo: the root package.json's typecheck, lint and test, then `verify.full`.
 * A `verify.full` step named like a detected one replaces it in place.
 */
export function fullSteps(root: string, config: KimevoConfig): Step[] {
  const scripts = scriptsOf(root, '')
  const detected: Step[] = (['typecheck', 'lint', 'test'] as const)
    .filter((script) => scripts[script])
    .map((script) => ({ name: script, cwd: root, command: run(config.packageManager, script) }))
  const configured = stepsFromConfig(root, '', [], config.verify.full)
  const replaced = detected.map((step) => configured.find((each) => each.name === step.name) ?? step)
  return [...replaced, ...configured.filter((step) => !detected.some((each) => each.name === step.name))]
}

/** Suites not asked for that the change may affect: worth telling the user they did not run. */
export function suitesNotRun(config: KimevoConfig, asked: string[], files: string[] | 'all'): string[] {
  return Object.entries(config.verify.suites)
    .filter(([name]) => !asked.includes(name))
    .filter(
      ([, suite]) =>
        files === 'all' ||
        suite.affects === undefined ||
        files.some((file) => suite.affects?.some((prefix) => file.startsWith(prefix)))
    )
    .map(([name]) => name)
}

/**
 * `--changed` runs each changed project's related tests. Tests in other projects can reach the change
 * through imports too (a shared library, say); this names those projects so they can be run.
 */
export function otherProjectTests(kimevo: Kimevo, files: string[]): string | undefined {
  const code = new RegExp(kimevo.config.codeFiles)
  const changedCode = files.filter((file) => code.test(file))
  if (changedCode.length === 0) {
    return undefined
  }
  try {
    const hasPackageJson = (dir: string): boolean => existsSync(path.join(kimevo.repoRoot, dir, 'package.json'))
    const tested = new Set(changedCode.map((file) => projectOf(file, hasPackageJson)))
    const outside = impactOf(kimevo, changedCode).tests.filter((test) => !tested.has(projectOf(test, hasPackageJson)))
    if (outside.length === 0) {
      return undefined
    }
    const projects = [...new Set(outside.map((test) => projectOf(test, hasPackageJson) || '(root)'))].sort()
    return `NOT RUN  ${outside.length} test file(s) in other projects reach this change (${projects.join(', ')}); \`kimevo impact --changed\` lists them`
  } catch {
    return undefined // the graph is a hint; verify does not fail on it
  }
}

function argValues(args: string[], flag: string): string[] {
  return args.flatMap((arg, index) => (arg === flag && args[index + 1] !== undefined ? [args[index + 1] as string] : []))
}

/** `kimevo verify`; returns the exit code. */
export function verifyCommand(kimevo: Kimevo, args: string[]): number {
  const { repoRoot: root, config } = kimevo
  const isOnlyChanged = args.includes('--changed')
  const suites = argValues(args, '--with')
  const unknown = suites.filter((name) => config.verify.suites[name] === undefined)
  if (unknown.length > 0) {
    console.error(`kimevo verify: no suite named ${unknown.join(', ')} in .kimevo/config.json (verify.suites)`)
    return 1
  }

  const files = isOnlyChanged ? changedFiles(root, config.baseRefs) : []
  const steps: Step[] = [
    ...(isOnlyChanged ? changedSteps(root, files, config) : fullSteps(root, config)),
    // Decision records are cheap to check and any code change can break their anchors.
    { name: 'check decisions', run: () => checkCommand(kimevo, isOnlyChanged ? ['--changed'] : []) },
    ...(existsSync(path.join(kimevo.kimevoDir, ONTOLOGY_DIR))
      ? [{ name: 'check ontology', run: () => ontologyCommand(kimevo, 'check') }]
      : []),
    ...suites.flatMap((name) => stepsFromConfig(root, '', [], config.verify.suites[name]?.steps ?? [])),
  ]

  const results: { name: string; ok: boolean; seconds: number }[] = []
  for (const step of steps) {
    const started = Date.now()
    let ok: boolean
    if ('run' in step) {
      console.log(`\n=== ${step.name}`)
      ok = step.run() === 0
    } else {
      console.log(`\n=== ${step.name}: ${step.command.join(' ')}`)
      const [program = 'true', ...programArgs] = step.command
      ok = spawnSync(program, programArgs, { cwd: step.cwd, stdio: 'inherit' }).status === 0
    }
    results.push({ name: step.name, ok, seconds: Math.round((Date.now() - started) / 1000) })
  }

  console.log('\n=== verify summary')
  for (const result of results) {
    console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name} (${result.seconds}s)`)
  }
  for (const name of suitesNotRun(config, suites, isOnlyChanged ? files : 'all')) {
    console.log(`NOT RUN  suite "${name}". If behaviour it covers changed, run: kimevo verify --with ${name}`)
  }
  if (isOnlyChanged) {
    const hint = otherProjectTests(kimevo, files)
    if (hint !== undefined) {
      console.log(hint)
    }
  }
  const rules = sizeRules(config)
  const size = sizeVerdict(changedLines(branchNumstat(root, config.baseRefs), rules), rules)
  if (size !== undefined) {
    console.log(size.message)
  }
  return results.some((result) => !result.ok) || size?.failed === true ? 1 : 0
}
