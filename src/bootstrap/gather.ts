/**
 * What `kimevo bootstrap` gathers for an agent to condense: an index of the repo's instruction files,
 * docs and tool configs. Deterministic and local; the agent reads the files' text itself.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { Visibility } from '../config'
import { git } from '../git'

export type Doc = { path: string; lines: number; headings: string[] }
export type Enforced = { path: string; scripts?: Record<string, string> }
export type Sources = { instructions: Doc[]; docs: Doc[]; enforced: Enforced[] }

/** Folders whose files are vendored, built or generated: never a source of rules. */
const SKIPPED_DIR = /(^|\/)(node_modules|dist|build|out|coverage|generated|vendor|\.next|\.kimevo|\.claude\/worktrees)\//

/** Files agents are told to follow, by name. */
const INSTRUCTION_FILE =
  /(^|\/)(CLAUDE(\.local)?\.md|AGENTS\.md|GEMINI\.md|CONTRIBUTING\.md|[^/]*GUIDELINES[^/]*\.md|copilot-instructions\.md)$|^\.cursor\/rules\/.+\.mdc$|^\.cursorrules$/i

/** Instruction files people keep untracked (and so `git ls-files` misses). */
const LOCAL_INSTRUCTION_FILES = ['CLAUDE.local.md', '.claude/CLAUDE.md']

/** Tool configs: where rules are enforced rather than written down. */
const ENFORCED_FILE = new RegExp(
  [
    '(^|/)eslint\\.config\\.[cm]?[jt]s$',
    '(^|/)\\.eslintrc(\\.[a-z]+)?$',
    '(^|/)\\.prettierrc(\\.[a-z]+)?$',
    '(^|/)prettier\\.config\\.[cm]?[jt]s$',
    '(^|/)biome\\.jsonc?$',
    '(^|/)\\.oxlintrc\\.json$',
    '(^|/)\\.editorconfig$',
    '(^|/)tsconfig[^/]*\\.json$',
    '(^|/)(jest|vitest|playwright)\\.config\\.[cm]?[jt]s$',
    '(^|/)commitlint\\.config\\.[cm]?[jt]s$',
    '(^|/)\\.pre-commit-config\\.yaml$',
    '(^|/)lefthook\\.ya?ml$',
    '^\\.husky/[^/]+$',
    '^\\.github/workflows/[^/]+\\.ya?ml$',
    '(^|/)(pyproject\\.toml|ruff\\.toml|setup\\.cfg|\\.golangci\\.ya?ml|rustfmt\\.toml|clippy\\.toml)$',
    '(^|/)package\\.json$',
  ].join('|')
)

const MAX_HEADINGS = 40

export function headingsOf(markdown: string): string[] {
  let inFence = false
  const headings: string[] = []
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
    } else if (!inFence && /^#{1,3}\s/.test(line)) {
      headings.push(line.trim())
    }
  }
  return headings.slice(0, MAX_HEADINGS)
}

function docOf(root: string, file: string): Doc {
  const text = readFileSync(path.join(root, file), 'utf8')
  return { path: file, lines: text.split('\n').length, headings: headingsOf(text) }
}

function bySize(a: Doc, b: Doc): number {
  return b.lines - a.lines || a.path.localeCompare(b.path)
}

/** Classifies a repo's files (repo-relative) into instruction files, docs and tool configs. */
export function classify(files: string[]): { instructions: string[]; docs: string[]; enforced: string[] } {
  const kept = files.filter((file) => !SKIPPED_DIR.test(file))
  const instructions = kept.filter((file) => INSTRUCTION_FILE.test(file))
  const docs = kept.filter(
    (file) => /\.mdx?$/i.test(file) && !instructions.includes(file) && !/(^|\/)CHANGELOG[^/]*$/i.test(file)
  )
  const enforced = kept.filter((file) => ENFORCED_FILE.test(file))
  return { instructions, docs, enforced }
}

/**
 * The sources of a repo. Untracked instruction files are included only in local mode: in tracked
 * mode the rules are committed, and must not carry what someone kept private.
 */
export function gather(root: string, visibility: Visibility): Sources {
  const tracked = git(root, ['ls-files', '-z']).split('\0').filter((file) => file !== '')
  const { instructions, docs, enforced } = classify(tracked)
  if (visibility === 'local') {
    for (const file of LOCAL_INSTRUCTION_FILES) {
      if (!instructions.includes(file) && existsSync(path.join(root, file))) {
        instructions.push(file)
      }
    }
  }
  const existing = (file: string): boolean => existsSync(path.join(root, file))
  return {
    instructions: instructions.filter(existing).map((file) => docOf(root, file)).sort(bySize),
    docs: docs.filter(existing).map((file) => docOf(root, file)).sort(bySize),
    enforced: enforced.filter(existing).sort().map((file) => {
      if (path.basename(file) !== 'package.json') {
        return { path: file }
      }
      const scripts = (JSON.parse(readFileSync(path.join(root, file), 'utf8')) as { scripts?: Record<string, string> }).scripts
      return scripts ? { path: file, scripts } : { path: file }
    }),
  }
}
