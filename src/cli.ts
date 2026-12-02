#!/usr/bin/env node
/**
 * kime: keeps a repo's knowledge on disk and checked against the code.
 *
 *   kime verify [--changed] [--with <suite>]   run the checks a change must pass
 *   kime decisions check [--changed]           check decision records against the code
 *   kime decisions touched < files             records anchored to the files on stdin
 *   kime hook <stop|head-move|pr-guard>        Claude Code hooks (read the hook input on stdin)
 *   kime paths                                 where Kime finds this repo's knowledge
 */

import { load, loadOrExit } from './config'
import { checkCommand, touchedLines } from './decisions/check'
import { headMoveHook } from './hooks/head-move'
import { prGuardHook } from './hooks/pr-guard'
import { readStdin } from './hooks/shared'
import { type HookResult, stopHook } from './hooks/stop'
import { verifyCommand } from './verify'

const USAGE = `kime: keeps a repo's knowledge on disk and checked against the code.

  kime verify [--changed] [--with <suite>]   run the checks a change must pass
  kime decisions check [--changed]           check decision records against the code
  kime decisions touched < files             records anchored to the files on stdin
  kime hook <stop|head-move|pr-guard>        Claude Code hooks (hook input on stdin)
  kime paths                                 where Kime finds this repo's knowledge

Environment: KIME_DIR (use this .kime folder), KIME_SKIP_VERIFY=1, KIME_SKIP_PR_SIZE=1.`

const HOOKS: Record<string, (kime: NonNullable<ReturnType<typeof load>>, input: string) => HookResult> = {
  stop: stopHook,
  'head-move': (kime) => headMoveHook(kime),
  'pr-guard': prGuardHook,
}

/**
 * Runs a hook. A repo without `.kime/` is left alone (the plugin may be on everywhere), and a hook
 * that breaks fails open: it must never stop Claude working because Kime itself is broken.
 */
function hook(name: string | undefined): number {
  const handler = name === undefined ? undefined : HOOKS[name]
  if (handler === undefined) {
    console.error(`kime hook: unknown hook "${name ?? ''}"; one of ${Object.keys(HOOKS).join(', ')}`)
    return 1
  }
  const input = readStdin()
  try {
    const kime = load(process.env.CLAUDE_PROJECT_DIR ?? process.cwd())
    if (kime === undefined) {
      return 0
    }
    const result = handler(kime, input)
    if (result.stdout) {
      process.stdout.write(`${result.stdout}\n`)
    }
    if (result.stderr) {
      process.stderr.write(`${result.stderr}\n`)
    }
    return result.code
  } catch (error) {
    process.stderr.write(`kime hook ${name ?? ''} failed and let the action through: ${(error as Error).message}\n`)
    return 0
  }
}

function main(args: string[]): number {
  const [command, sub, ...rest] = args
  switch (command) {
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
      console.error('kime decisions: use "check" or "touched"')
      return 1
    case 'hook':
      return hook(sub)
    case 'paths': {
      const kime = loadOrExit()
      console.log(`repo:      ${kime.repoRoot}\nknowledge: ${kime.kimeDir}\ndecisions: ${kime.decisionsDir}\nstate:     ${kime.stateDir}`)
      return 0
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE)
      return 0
    default:
      console.error(`kime: unknown command "${command}"\n\n${USAGE}`)
      return 1
  }
}

process.exitCode = main(process.argv.slice(2))
