import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { git } from '../git'

/** Hooks are off for a session with this set to 1. */
export function isSkipped(variable: 'KIMEVO_SKIP_VERIFY' | 'KIMEVO_SKIP_PR_SIZE'): boolean {
  return process.env[variable] === '1'
}

export function readStdin(): string {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

export function parseJson<T>(text: string): Partial<T> {
  try {
    return JSON.parse(text) as Partial<T>
  } catch {
    return {}
  }
}

/** The command that runs this Kimevo CLI again, for hooks that run a check as a child process. */
export function selfCommand(): string[] {
  return [process.execPath, path.resolve(__dirname, '..', 'cli.js')]
}

/** A hash of the diff of `files` against `base` plus their contents: equal means nothing changed. */
export function fingerprint(root: string, base: string, files: string[], extra = ''): string {
  const hash = createHash('sha1').update(extra)
  if (files.length > 0) {
    hash.update(git(root, ['diff', base, '--', ...files]))
  }
  for (const file of files) {
    const absolute = path.join(root, file)
    if (existsSync(absolute)) {
      hash.update(file).update(readFileSync(absolute))
    }
  }
  return hash.digest('hex')
}

export function readState(stateDir: string, name: string): string | undefined {
  const file = path.join(stateDir, name)
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined
}

export function writeState(stateDir: string, name: string, value: string): void {
  writeFileSync(path.join(stateDir, name), `${value}\n`)
}
