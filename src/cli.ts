#!/usr/bin/env node
/**
 * kimevo: keeps a repo's knowledge on disk and checked against the code.
 *
 *   kimevo init [--local|--tracked] [--agents claude,agents-md] [--base <ref>] [--dry-run]
 *   kimevo doctor                                check the setup is present, wired and sane
 *   kimevo verify [--changed] [--with <suite>]   run the checks a change must pass
 *   kimevo decisions check [--changed]           check decision records against the code
 *   kimevo decisions touched < files             records anchored to the files on stdin
 *   kimevo decisions accept|reject <number>      act on a draft record
 *   kimevo bootstrap [--only parts] | check      gather sources for an agent to condense; check its drafts
 *   kimevo rules check [--draft] | accept        check RULES.md (or the draft); accept the draft
 *   kimevo q <term> [--json] [--drafts]          what a domain term means, its code, lifecycle, decisions
 *   kimevo ontology check | accept|reject <id>   check the curated ontology; act on a drafted entry
 *   kimevo graph build                           rebuild the code's structural graph now
 *   kimevo impact <file|path#symbol>… | --changed  what a change reaches: tests, ops, tables, entities
 *   kimevo hook <stop|head-move|pr-guard>        Claude Code hooks (read the hook input on stdin)
 *   kimevo paths                                 where Kimevo finds this repo's knowledge
 *   kimevo --version
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { bootstrapCommand } from './bootstrap/command'
import { load, loadOrExit } from './config'
import { checkCommand, touchedLines } from './decisions/check'
import { draftCommand } from './decisions/drafts'
import { headMoveHook } from './hooks/head-move'
import { prGuardHook } from './hooks/pr-guard'
import { readStdin } from './hooks/shared'
import { type HookResult, stopHook } from './hooks/stop'
import { doctorCommand } from './init/doctor'
import { initCommand } from './init/init'
import { impactCommand } from './graph/impact'
import { graphCommand } from './graph/structure'
import { ontologyCommand, queryCommand } from './ontology/command'
import { draftsCommand } from './ontology/drafts'
import { rulesCommand } from './rules/command'
import { verifyCommand } from './verify'

function version(): string {
  const manifest = path.resolve(__dirname, '..', 'package.json')
  return (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version
}

const USAGE = `kimevo: keeps a repo's knowledge on disk and checked against the code.

  kimevo init [--local|--tracked] [--agents claude,agents-md] [--base <ref>] [--dry-run]
                                             set this repo up (safe to re-run)
  kimevo doctor                                check the setup is present, wired and sane
  kimevo verify [--changed] [--with <suite>]   run the checks a change must pass
  kimevo decisions check [--changed]           check decision records against the code
  kimevo decisions touched < files             records anchored to the files on stdin
  kimevo decisions accept|reject <number>      act on a draft record (from bootstrap)
  kimevo bootstrap [--only parts] | check      gather sources for an agent to condense; check its drafts
                                             (parts: rules, decisions, ontology)
  kimevo rules check [--draft] | accept        check RULES.md (or the draft); accept the draft
  kimevo q <term> [--json] [--drafts]          what a domain term means, its code, lifecycle, decisions
  kimevo ontology check                        check the curated ontology against the code
  kimevo ontology accept|reject <id> | --all   act on a drafted ontology entry (from bootstrap)
  kimevo impact <file|path#symbol>… | --changed [--json]
                                             tests, dependents, tables, operations and records a change reaches
  kimevo graph build                           rebuild the code graph cache and summarise it
  kimevo hook <stop|head-move|pr-guard>        Claude Code hooks (hook input on stdin)
  kimevo paths                                 where Kimevo finds this repo's knowledge

Environment: KIMEVO_DIR (use this .kimevo folder), KIMEVO_SKIP_VERIFY=1, KIMEVO_SKIP_PR_SIZE=1.`

const HOOKS: Record<string, (kimevo: NonNullable<ReturnType<typeof load>>, input: string) => HookResult> = {
  stop: stopHook,
  'head-move': (kimevo) => headMoveHook(kimevo),
  'pr-guard': prGuardHook,
}

/**
 * Runs a hook. A repo without `.kimevo/` is left alone (the plugin may be on everywhere), and a hook
 * that breaks fails open: it must never stop Claude working because Kimevo itself is broken.
 */
function hook(name: string | undefined): number {
  const handler = name === undefined ? undefined : HOOKS[name]
  if (handler === undefined) {
    console.error(`kimevo hook: unknown hook "${name ?? ''}"; one of ${Object.keys(HOOKS).join(', ')}`)
    return 1
  }
  const input = readStdin()
  try {
    const kimevo = load(process.env.CLAUDE_PROJECT_DIR ?? process.cwd())
    if (kimevo === undefined) {
      return 0
    }
    const result = handler(kimevo, input)
    if (result.stdout) {
      process.stdout.write(`${result.stdout}\n`)
    }
    if (result.stderr) {
      process.stderr.write(`${result.stderr}\n`)
    }
    return result.code
  } catch (error) {
    process.stderr.write(`kimevo hook ${name ?? ''} failed and let the action through: ${(error as Error).message}\n`)
    return 0
  }
}

function main(args: string[]): number {
  const [command, sub, ...rest] = args
  switch (command) {
    case 'init':
      return initCommand(args.slice(1))
    case 'doctor':
      return doctorCommand()
    case '--version':
    case '-v':
      console.log(version())
      return 0
    case 'verify':
      return verifyCommand(loadOrExit(), args.slice(1))
    case 'decisions':
      if (sub === 'check') {
        return checkCommand(loadOrExit(), rest)
      }
      if (sub === 'touched') {
        const files = readStdin()
          .split('\n')
          .map((file) => file.trim())
          .filter((file) => file !== '')
        for (const line of touchedLines(loadOrExit(), files)) {
          console.log(line)
        }
        return 0
      }
      if (sub === 'accept' || sub === 'reject') {
        return draftCommand(loadOrExit(), sub, rest[0])
      }
      console.error('kimevo decisions: use "check", "touched", "accept <number>" or "reject <number>"')
      return 1
    case 'bootstrap':
      return bootstrapCommand(loadOrExit(), args.slice(1))
    case 'rules':
      return rulesCommand(loadOrExit(), sub, rest)
    case 'q':
      return queryCommand(loadOrExit(), args.slice(1))
    case 'ontology':
      if (sub === 'accept' || sub === 'reject') {
        return draftsCommand(loadOrExit(), sub, rest[0])
      }
      return ontologyCommand(loadOrExit(), sub)
    case 'graph':
      return graphCommand(loadOrExit(), sub)
    case 'impact':
      return impactCommand(loadOrExit(), args.slice(1))
    case 'hook':
      return hook(sub)
    case 'paths': {
      const kimevo = loadOrExit()
      console.log(`repo:      ${kimevo.repoRoot}\nknowledge: ${kimevo.kimevoDir}\ndecisions: ${kimevo.decisionsDir}\nstate:     ${kimevo.stateDir}`)
      return 0
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE)
      return 0
    default:
      console.error(`kimevo: unknown command "${command}"\n\n${USAGE}`)
      return 1
  }
}

process.exitCode = main(process.argv.slice(2))
