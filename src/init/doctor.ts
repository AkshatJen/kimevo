/**
 * `kime doctor`: read-only checks that a repo's Kime setup is present, wired and sane. Prints one
 * line per check (PASS / WARN / FAIL) and exits non-zero on any FAIL. Re-running `kime init` fixes
 * most of what it finds.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { findKimeDir, type Kime, load } from '../config'
import { git, refExists, repoRoot } from '../git'
import { type Agent, agentsMdPointer, canonicalInstructions, claudePointer, inlinedFrom } from './instructions'
import { MARKDOWN, readSection } from './sections'
import { hasAnyKimeHook, hasCurrentKimeHooks, type Settings } from './settings'

export type Level = 'PASS' | 'WARN' | 'FAIL'
export type Finding = { level: Level; message: string }

const pass = (message: string): Finding => ({ level: 'PASS', message })
const warn = (message: string): Finding => ({ level: 'WARN', message })
const fail = (message: string): Finding => ({ level: 'FAIL', message })

export function onPath(program: string): string | undefined {
  const result = spawnSync('sh', ['-c', 'command -v "$0"', program], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

function read(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

function readSettings(file: string): Settings | 'invalid' | undefined {
  const text = read(file)
  if (text === undefined) {
    return undefined
  }
  try {
    return JSON.parse(text) as Settings
  } catch {
    return 'invalid'
  }
}

function isIgnored(root: string, file: string): boolean {
  return spawnSync('git', ['check-ignore', '-q', file], { cwd: root }).status === 0
}

function isTracked(root: string, file: string): boolean {
  return git(root, ['ls-files', '--', file]).trim() !== ''
}

function setupFindings(kime: Kime, kimeOnPath: string | null): Finding[] {
  const home = path.dirname(kime.kimeDir)
  const findings = [
    kimeOnPath
      ? pass(`kime on PATH: ${kimeOnPath}`)
      : fail('kime is not on PATH, so every hook skips silently: npm i -g kime (or npm link in the Kime repo)'),
    pass(`config: ${path.join(kime.kimeDir, 'config.json')} (visibility ${kime.config.visibility})`),
  ]
  if (!['local', 'tracked'].includes(kime.config.visibility)) {
    findings.push(fail(`config: visibility "${String(kime.config.visibility)}" is not local or tracked`))
  }
  const missing = ['confirmed', 'pending'].filter((folder) => !existsSync(path.join(kime.decisionsDir, folder)))
  findings.push(
    missing.length === 0
      ? pass('decisions: confirmed/ and pending/ present')
      : fail(`decisions: missing ${missing.join(', ')}; re-run kime init`)
  )
  const ignored = isIgnored(home, '.kime/config.json')
  if (kime.config.visibility === 'local') {
    findings.push(
      ignored && !isTracked(home, '.kime')
        ? pass('visibility: .kime/ is git-ignored and untracked')
        : fail('visibility: local, but .kime/ is tracked or not ignored; re-run kime init')
    )
  } else {
    findings.push(ignored ? fail('visibility: tracked, but .kime/ is git-ignored') : pass('visibility: .kime/ can be committed'))
  }
  return findings
}

function hookFindings(home: string, settingsFile: string, otherSettingsFile: string): Finding[] {
  const findings: Finding[] = []
  const settings = readSettings(path.join(home, settingsFile))
  if (settings === 'invalid') {
    findings.push(fail(`claude: ${settingsFile} is not valid JSON`))
  } else if (settings === undefined || !hasAnyKimeHook(settings)) {
    findings.push(fail(`claude: no Kime hooks in ${settingsFile}; re-run kime init`))
  } else if (!hasCurrentKimeHooks(settings)) {
    findings.push(fail(`claude: Kime hooks in ${settingsFile} are out of date; re-run kime init`))
  } else {
    findings.push(pass(`claude: hooks wired in ${settingsFile}`))
  }
  const other = readSettings(path.join(home, otherSettingsFile))
  if (other !== undefined && other !== 'invalid' && hasAnyKimeHook(other)) {
    findings.push(warn(`claude: Kime hooks also in ${otherSettingsFile}, so they run twice; re-run kime init`))
  }
  return findings
}

function wiringFindings(kime: Kime): Finding[] {
  const home = path.dirname(kime.kimeDir)
  const local = kime.config.visibility === 'local'
  const claudeFile = local ? 'CLAUDE.local.md' : 'CLAUDE.md'
  const claudeSection = readSection(read(path.join(home, claudeFile)) ?? '', MARKDOWN)
  const agentsSection = readSection(read(path.join(home, 'AGENTS.md')) ?? '', MARKDOWN)
  const agents: Agent[] = [
    ...(claudeSection !== undefined ? (['claude'] as const) : []),
    ...(agentsSection !== undefined ? (['agents-md'] as const) : []),
  ]
  const findings: Finding[] = []

  const canonical = readSection(read(path.join(kime.kimeDir, 'AGENTS.md')) ?? '', MARKDOWN)
  if (canonical === undefined) {
    findings.push(fail('instructions: .kime/AGENTS.md has no Kime section; re-run kime init'))
  } else if (canonical !== canonicalInstructions(kime.config, agents, inlinedFrom(kime.kimeDir)).trim()) {
    findings.push(warn('instructions: .kime/AGENTS.md is out of date with the config, RULES.md or the ontology; re-run kime init'))
  } else {
    findings.push(pass('instructions: .kime/AGENTS.md current'))
  }

  if (claudeSection === undefined) {
    findings.push(warn(`claude: no pointer in ${claudeFile} (fine if you do not use Claude Code; else re-run kime init)`))
  } else {
    findings.push(
      claudeSection === claudePointer()
        ? pass(`claude: ${claudeFile} imports .kime/AGENTS.md`)
        : warn(`claude: pointer in ${claudeFile} is out of date; re-run kime init`)
    )
    findings.push(
      ...hookFindings(
        home,
        local ? '.claude/settings.local.json' : '.claude/settings.json',
        local ? '.claude/settings.json' : '.claude/settings.local.json'
      )
    )
  }

  if (agentsSection !== undefined) {
    findings.push(
      agentsSection === agentsMdPointer()
        ? pass('agents-md: AGENTS.md points at .kime/AGENTS.md')
        : warn('agents-md: pointer in AGENTS.md is out of date; re-run kime init')
    )
  } else if (local && existsSync(path.join(home, 'AGENTS.md')) && isTracked(home, 'AGENTS.md')) {
    findings.push(warn('agents-md: AGENTS.md is tracked, so local mode left it alone; other agents will not find .kime/'))
  } else {
    findings.push(warn('agents-md: no pointer in AGENTS.md (fine if you only use Claude Code)'))
  }
  return findings
}

function configFindings(kime: Kime): Finding[] {
  const { config, repoRoot: root } = kime
  const findings: Finding[] = []
  for (const [key, refs] of [['baseRefs', config.baseRefs], ['mainRefs', config.mainRefs]] as const) {
    const found = refs.filter((ref) => refExists(root, ref))
    findings.push(
      found.length > 0
        ? pass(`${key}: ${found.join(', ')} resolve`)
        : warn(`${key}: none of ${refs.join(', ')} resolve (fetch, or fix them in config.json)`)
    )
  }
  for (const [key, pattern] of [['codeFiles', config.codeFiles], ['size.excluded', config.size.excluded]] as const) {
    try {
      new RegExp(pattern)
    } catch (error) {
      findings.push(fail(`${key}: not a valid regex: ${(error as Error).message}`))
    }
  }
  const steps = [
    ...config.verify.full,
    ...Object.values(config.verify.projects).flat(),
    ...Object.values(config.verify.suites).flatMap((suite) => suite.steps),
  ]
  const programs = [...new Set(steps.flatMap((step) => step.command.slice(0, 1)))]
  const missing = programs.filter((program) => onPath(program) === undefined)
  if (missing.length > 0) {
    findings.push(fail(`verify: not on PATH: ${missing.join(', ')}`))
  }
  for (const [name, suite] of Object.entries(config.verify.suites)) {
    if (suite.steps.length === 0) {
      findings.push(warn(`verify: suite "${name}" has no steps`))
    }
  }
  if (config.verify.full.length === 0 && !existsSync(path.join(root, 'package.json'))) {
    findings.push(warn('verify: no steps (no verify.full and no package.json); fill verify.full in config.json'))
  } else if (missing.length === 0) {
    findings.push(pass('verify: steps configured and their programs found'))
  }
  return findings
}

/** `kimeOnPath`: where kime is on PATH, or null when it is not (default: look it up). */
export function diagnose(kime: Kime, kimeOnPath: string | null = onPath('kime') ?? null): Finding[] {
  return [...setupFindings(kime, kimeOnPath), ...wiringFindings(kime), ...configFindings(kime)]
}

/** `kime doctor`; returns the exit code. */
export function doctorCommand(cwd: string = process.cwd()): number {
  const root = repoRoot(cwd)
  if (root === undefined) {
    console.error('kime doctor: not inside a git repository')
    return 1
  }
  if (findKimeDir(root) === undefined) {
    console.error('FAIL  no .kime/config.json here or in the main checkout: run kime init')
    return 1
  }
  let findings: Finding[]
  try {
    const kime = load(cwd)
    findings = kime === undefined ? [] : diagnose(kime)
  } catch (error) {
    findings = [fail(`config: ${(error as Error).message}`)]
  }
  for (const finding of findings) {
    console.log(`${finding.level}  ${finding.message}`)
  }
  const failed = findings.filter((finding) => finding.level === 'FAIL').length
  const warned = findings.filter((finding) => finding.level === 'WARN').length
  console.log(`\n${failed} failure(s), ${warned} warning(s)`)
  return failed > 0 ? 1 : 0
}
