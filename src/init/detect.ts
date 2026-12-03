/**
 * What `kimevo init` can tell about a repo by looking: its default branch and its Node setup. Other
 * stacks are not detected yet; init leaves their verify steps for the user to fill in.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { KimevoConfig } from '../config'
import { git, refExists } from '../git'

export type Detected = {
  /** The default branch, without a remote, e.g. `main`. */
  defaultBranch: string
  remote: string | undefined
  node:
    | {
        packageManager: KimevoConfig['packageManager']
        workspaces: boolean
        /** Root package.json scripts verify can run in full mode. */
        scripts: string[]
      }
    | undefined
}

function originHead(root: string): string | undefined {
  try {
    return git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).trim() || undefined
  } catch {
    return undefined
  }
}

/** The default branch: origin's HEAD, else the first of main/master/develop that exists, else main. */
export function detectDefaultBranch(root: string): { branch: string; remote: string | undefined } {
  const head = originHead(root)
  if (head?.startsWith('origin/')) {
    return { branch: head.slice('origin/'.length), remote: 'origin' }
  }
  const remote = refExists(root, 'origin/main') || refExists(root, 'origin/master') ? 'origin' : undefined
  for (const branch of ['main', 'master', 'develop']) {
    if (refExists(root, branch) || refExists(root, `origin/${branch}`)) {
      return { branch, remote }
    }
  }
  return { branch: 'main', remote }
}

export function detectPackageManager(root: string): KimevoConfig['packageManager'] {
  if (existsSync(path.join(root, 'pnpm-lock.yaml'))) {
    return 'pnpm'
  }
  if (existsSync(path.join(root, 'yarn.lock'))) {
    return 'yarn'
  }
  return 'npm'
}

export function detect(root: string): Detected {
  const { branch, remote } = detectDefaultBranch(root)
  const manifest = path.join(root, 'package.json')
  let node: Detected['node']
  if (existsSync(manifest)) {
    const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
      workspaces?: unknown
      scripts?: Record<string, string>
    }
    node = {
      packageManager: detectPackageManager(root),
      workspaces: pkg.workspaces !== undefined || existsSync(path.join(root, 'pnpm-workspace.yaml')),
      scripts: ['typecheck', 'lint', 'test'].filter((script) => pkg.scripts?.[script] !== undefined),
    }
  }
  return { defaultBranch: branch, remote, node }
}

/** The config init writes: only what differs from the defaults or was detected. */
export function initialConfig(detected: Detected, visibility: KimevoConfig['visibility']): Record<string, unknown> {
  const { defaultBranch: branch, remote } = detected
  const config: Record<string, unknown> = {
    visibility,
    baseRefs: remote ? [`${remote}/${branch}`, branch] : [branch],
    mainRefs: remote ? [branch, `${remote}/${branch}`] : [branch],
  }
  if (detected.node) {
    config.packageManager = detected.node.packageManager
  } else {
    // Nothing detected to run: the user fills in verify.full (and codeFiles for their language).
    config.verify = { full: [] }
  }
  return config
}
