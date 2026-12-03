/** Git queries Kimevo needs: where the checkout is, and what this branch changes. */

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 256 * 1024 * 1024,
  })
}

function tryGit(cwd: string, args: string[]): string | undefined {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
}

/** The top of the checkout containing `cwd`, or undefined outside a git repo. */
export function repoRoot(cwd: string): string | undefined {
  return tryGit(cwd, ['rev-parse', '--show-toplevel'])
}

/** This checkout's own git dir (a worktree has its own), absolute. */
export function gitDir(root: string): string {
  return path.resolve(root, git(root, ['rev-parse', '--git-dir']).trim())
}

/** The git dir shared by every checkout of the repo; its parent is the main checkout. */
export function gitCommonDir(root: string): string {
  return path.resolve(root, git(root, ['rev-parse', '--git-common-dir']).trim())
}

export function refExists(root: string, ref: string): boolean {
  return tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== undefined
}

/** Where this branch left the first of `refs` that resolves, so a diff against it is the branch's own work. */
export function branchBase(root: string, refs: string[]): string {
  for (const ref of refs) {
    const base = tryGit(root, ['merge-base', 'HEAD', ref])
    if (base !== undefined) {
      return base
    }
  }
  return 'HEAD'
}

function untracked(root: string): string[] {
  return git(root, ['ls-files', '--others', '--exclude-standard'])
    .split('\n')
    .filter((file) => file !== '' && existsSync(path.join(root, file)))
}

/** Files changed on this branch, committed or not, plus untracked files; repo-relative, still on disk, sorted. */
export function changedFiles(root: string, refs: string[]): string[] {
  const diffed = git(root, ['diff', '--name-only', '--diff-filter=ACMR', branchBase(root, refs)])
    .split('\n')
    .filter((file) => file !== '')
  const files = new Set([...diffed, ...untracked(root)])
  return [...files].filter((file) => existsSync(path.join(root, file))).sort()
}

/**
 * This branch's changes as `git diff --numstat` lines (added, removed, file), counting each
 * untracked file's lines as added, since `git diff` does not see them until they are added.
 */
export function branchNumstat(root: string, refs: string[]): string {
  const numstat = git(root, ['diff', '--numstat', branchBase(root, refs)])
  const fresh = untracked(root).map((file) => {
    const text = readFileSync(path.join(root, file), 'utf8')
    return `${text.split('\n').length}\t0\t${file}`
  })
  return [numstat.trimEnd(), ...fresh].filter((line) => line !== '').join('\n')
}

/** Reads files as committed on `ref`, without checking it out. */
export function refReader(root: string, ref: string): { exists: (file: string) => boolean; read: (file: string) => string } {
  return {
    exists: (file) => tryGit(root, ['cat-file', '-e', `${ref}:${file}`]) !== undefined,
    read: (file) => git(root, ['show', `${ref}:${file}`]),
  }
}
