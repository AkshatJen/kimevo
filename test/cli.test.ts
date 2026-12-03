/**
 * End to end: the built CLI and hooks against a throwaway git repo. `npm test` builds first.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const CLI = path.resolve(__dirname, '..', 'dist', 'cli.js')

function kimevo(cwd: string, args: string[], input = ''): { code: number; out: string; err: string } {
  const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_PROJECT_DIR: cwd }
  delete env.KIMEVO_DIR
  delete env.KIMEVO_SKIP_VERIFY
  delete env.KIMEVO_SKIP_PR_SIZE
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8', env })
  return { code: result.status ?? -1, out: result.stdout, err: result.stderr }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

const RECORD = `---
status: accepted
type: invariant
decided: 2026-01-01
anchors:
  - src/orders.ts#cancelOrder
evidence:
  - test/orders.test.ts > cancelOrder > refunds a paid order
---

# A cancelled paid order is refunded
`

/** A repo on main with code, a test, and a local (git-ignored) .kimevo with one record, then a branch. */
function makeRepo(config: object = {}): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-')))
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  write(root, '.gitignore', '.kimevo/\n')
  write(root, 'src/orders.ts', 'export function cancelOrder() {}\n')
  write(root, 'test/orders.test.ts', "describe('cancelOrder', () => { it('refunds a paid order', () => {}) })\n")
  write(
    root,
    '.kimevo/config.json',
    JSON.stringify({
      verify: {
        projects: {
          '': [{ name: 'check', command: ['node', '-e', "process.exit(require('fs').readFileSync('src/orders.ts','utf8').includes('BROKEN')?1:0)"] }],
        },
      },
      size: { warn: 20, max: 40 },
      ...config,
    })
  )
  write(root, '.kimevo/decisions/confirmed/0001-cancelled-paid-order-is-refunded.md', RECORD)
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  git(root, 'checkout', '-q', '-b', 'feature')
  return root
}

const roots: string[] = []
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
})

function repo(config: object = {}): string {
  const root = makeRepo(config)
  roots.push(root)
  return root
}

describe('kimevo decisions check', () => {
  it('passes while anchors and evidence resolve, and fails once a symbol is renamed', () => {
    const root = repo()
    expect(kimevo(root, ['decisions', 'check'])).toMatchObject({ code: 0 })
    write(root, 'src/orders.ts', 'export function voidOrder() {}\n')
    const result = kimevo(root, ['decisions', 'check'])
    expect(result.code).toBe(1)
    expect(result.err).toContain('src/orders.ts does not declare "cancelOrder"')
  })

  it('lists the records anchored to files on stdin', () => {
    const root = repo()
    expect(kimevo(root, ['decisions', 'touched'], 'src/orders.ts\n').out).toContain(
      'A cancelled paid order is refunded'
    )
    expect(kimevo(root, ['decisions', 'touched'], 'src/other.ts\n').out).toBe('')
  })
})

describe('worktrees', () => {
  it('use the main checkout’s git-ignored .kimevo', () => {
    const root = repo()
    const worktree = `${root}-wt`
    roots.push(worktree)
    git(root, 'worktree', 'add', '-q', worktree, '-b', 'other')
    const result = kimevo(worktree, ['paths'])
    expect(result.out).toContain(`knowledge: ${path.join(root, '.kimevo')}`)
    expect(kimevo(worktree, ['decisions', 'check']).code).toBe(0)
  })
})

describe('kimevo verify --changed', () => {
  it('runs the configured steps for changed code and reports failures', () => {
    const root = repo()
    write(root, 'src/orders.ts', 'export function cancelOrder() { /* BROKEN */ }\n')
    const result = kimevo(root, ['verify', '--changed'])
    expect(result.code).toBe(1)
    expect(result.out).toMatch(/FAIL {2}check/)
    expect(result.out).toMatch(/PASS {2}check decisions/)
  })

  it('fails past the size limit', () => {
    const root = repo()
    write(root, 'src/big.ts', 'export const x = 1\n'.repeat(50))
    const result = kimevo(root, ['verify', '--changed'])
    expect(result.code).toBe(1)
    expect(result.out).toContain('past the 40-line PR limit')
  })
})

describe('hook stop', () => {
  it('does nothing when no code changed', () => {
    expect(kimevo(repo(), ['hook', 'stop'], '{}').code).toBe(0)
  })

  it('blocks once on a failing verify, then lets a repeated stop through', () => {
    const root = repo()
    write(root, 'src/orders.ts', 'export function cancelOrder() { /* BROKEN */ }\n')
    const blocked = kimevo(root, ['hook', 'stop'], '{}')
    expect(blocked.code).toBe(2)
    expect(blocked.err).toContain('kimevo verify --changed` failed')
    expect(kimevo(root, ['hook', 'stop'], '{"stop_hook_active": true}').code).toBe(0)
  })

  it('after verify passes, asks once for a review of the records the change touches', () => {
    const root = repo()
    write(root, 'src/orders.ts', 'export function cancelOrder() { return 1 }\n')
    const review = kimevo(root, ['hook', 'stop'], '{}')
    expect(review.code).toBe(2)
    expect(review.err).toContain('A cancelled paid order is refunded')
    expect(kimevo(root, ['hook', 'stop'], '{}').code).toBe(0)
  })
})

describe('hook head-move', () => {
  it('lists records anchored to code that came in with a HEAD move', () => {
    const root = repo()
    expect(kimevo(root, ['hook', 'head-move']).out).toBe('') // first sight: remembers HEAD
    write(root, 'src/orders.ts', 'export function cancelOrder() { return 2 }\n')
    git(root, 'commit', '-q', '-am', 'change')
    const moved = kimevo(root, ['hook', 'head-move'])
    expect(moved.out).toContain('HEAD moved')
    expect(moved.out).toContain('A cancelled paid order is refunded')
    expect(kimevo(root, ['hook', 'head-move']).out).toBe('')
  })
})

describe('hook pr-guard', () => {
  function edit(root: string, file: string, content: string): ReturnType<typeof kimevo> {
    return kimevo(root, ['hook', 'pr-guard'], JSON.stringify({ tool_name: 'Write', cwd: root, tool_input: { file_path: file, content } }))
  }

  it('denies an edit past the size limit and allows a small one', () => {
    const root = repo()
    expect(edit(root, 'src/a.ts', 'x\n').out).toBe('')
    const denied = edit(root, 'src/a.ts', 'x\n'.repeat(60))
    expect(JSON.parse(denied.out).hookSpecificOutput.permissionDecision).toBe('deny')
  })

  it('ignores local tooling paths', () => {
    expect(edit(repo(), '.kimevo/notes.md', 'x\n'.repeat(60)).out).toBe('')
  })

  it('denies a second domain', () => {
    const root = repo({ size: { warn: 400, max: 600, domains: [['src/', 'core'], ['web/', 'web']] } })
    write(root, 'src/b.ts', 'export const b = 1\n')
    const denied = edit(root, 'web/page.ts', 'x\n')
    expect(denied.out).toContain('PR domain limit')
  })
})

describe('repos without .kimevo', () => {
  it('leave every hook inert', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-bare-')))
    roots.push(root)
    git(root, 'init', '-q')
    write(root, 'a.ts', 'x')
    expect(kimevo(root, ['hook', 'stop'], '{}')).toMatchObject({ code: 0, out: '', err: '' })
    expect(kimevo(root, ['hook', 'head-move'])).toMatchObject({ code: 0, out: '' })
  })
})
