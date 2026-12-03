import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { load } from '../src/config'
import { diagnose, type Finding } from '../src/init/doctor'
import { applyPlan, type InitOptions, initCommand, planInit } from '../src/init/init'
import { HASH, MARKDOWN, readSection, removeSection, upsertSection } from '../src/init/sections'
import { hasCurrentKimevoHooks, hookCommand, type Settings, withKimevoHooks, withoutKimevoHooks } from '../src/init/settings'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

function readText(root: string, file: string): string {
  return readFileSync(path.join(root, file), 'utf8')
}

const roots: string[] = []
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

/** A Node repo with a commit on main and an origin/main to diff against. */
function repo(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-init-')))
  roots.push(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  write(root, 'package.json', JSON.stringify({ scripts: { typecheck: 'tsc', test: 'jest' } }))
  for (const [file, text] of Object.entries(files)) {
    write(root, file, text)
  }
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  return root
}

function init(cwd: string, options: InitOptions = {}): ReturnType<typeof planInit> {
  const plan = planInit(cwd, options)
  expect(plan.errors).toEqual([])
  applyPlan(plan)
  return plan
}

function changed(plan: ReturnType<typeof planInit>): string[] {
  return plan.changes.map((change) => path.relative(plan.target, change.file)).sort()
}

function problems(findings: Finding[]): string[] {
  return findings.filter((finding) => finding.level !== 'PASS').map((finding) => `${finding.level} ${finding.message}`)
}

describe('sections', () => {
  it('appends, replaces in place, and removes a managed section', () => {
    const once = upsertSection('# Mine\n', 'one', MARKDOWN)
    expect(readSection(once, MARKDOWN)).toBe('one')
    const twice = upsertSection(`${once}\nafter\n`, 'two', MARKDOWN)
    expect(twice).toContain('# Mine')
    expect(twice).toContain('after')
    expect(readSection(twice, MARKDOWN)).toBe('two')
    expect(removeSection(once, MARKDOWN)).toBe('# Mine\n')
    expect(upsertSection('', 'x', HASH)).toBe(`${HASH.start}\nx\n${HASH.end}\n`)
  })
})

describe('settings', () => {
  const mine: Settings = {
    permissions: { allow: ['Bash(ls)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-own-check' }] }] },
  }

  it('adds Kimevo hooks after the user\'s own, once, and removes only them', () => {
    const added = withKimevoHooks(withKimevoHooks(mine))
    expect(hasCurrentKimevoHooks(added)).toBe(true)
    expect(added.hooks?.Stop).toHaveLength(2)
    expect(added.hooks?.Stop?.[1]?.hooks[0]?.command).toBe(hookCommand('stop'))
    expect(withoutKimevoHooks(added)).toEqual(mine)
  })

  it('guards each command so machines without kimevo skip it', () => {
    expect(hookCommand('stop')).toBe('command -v kimevo >/dev/null 2>&1 || exit 0; kimevo hook stop')
  })
})

describe('kimevo init, local mode', () => {
  it('sets up .kimevo, pointers, hooks and the exclude file, and doctor finds it wired', () => {
    const root = repo()
    const plan = init(root)
    expect(changed(plan)).toEqual([
      '.claude/settings.local.json',
      '.git/info/exclude',
      '.kimevo/AGENTS.md',
      '.kimevo/config.json',
      '.kimevo/decisions/README.md',
      '.kimevo/decisions/TEMPLATE.md',
      '.kimevo/decisions/confirmed/.gitkeep',
      '.kimevo/decisions/pending/.gitkeep',
      '.kimevo/ontology/README.md',
      '.kimevo/ontology/entities/.gitkeep',
      'AGENTS.md',
      'CLAUDE.local.md',
    ])
    expect(JSON.parse(readText(root, '.kimevo/config.json'))).toEqual({
      visibility: 'local',
      baseRefs: ['origin/main', 'main'],
      mainRefs: ['main', 'origin/main'],
      packageManager: 'npm',
    })
    expect(readText(root, 'CLAUDE.local.md')).toContain('@.kimevo/AGENTS.md')
    expect(readText(root, '.kimevo/AGENTS.md')).toContain('Never mention them')
    expect(git(root, 'status', '--porcelain')).toBe('') // everything Kimevo wrote is ignored
    expect(problems(diagnose(load(root)!, '/usr/local/bin/kimevo'))).toEqual([])
  })

  it('changes nothing on a re-run, and keeps the user\'s config and records', () => {
    const root = repo()
    init(root)
    write(root, '.kimevo/config.json', JSON.stringify({ visibility: 'local', size: { warn: 99 } }))
    write(root, '.kimevo/decisions/confirmed/0001-a.md', 'mine')
    const again = init(root)
    expect(changed(again)).toEqual(['.kimevo/AGENTS.md']) // only the size in the instructions changed
    expect(readText(root, '.kimevo/AGENTS.md')).toContain('about 99 changed lines')
    expect(readText(root, '.kimevo/decisions/confirmed/0001-a.md')).toBe('mine')
    expect(changed(planInit(root, {}))).toEqual([])
  })

  it('owns the format docs: rewrites an edited or outdated one to the current version', () => {
    const root = repo()
    init(root)
    expect(readText(root, '.kimevo/ontology/README.md')).toMatch(/^<!-- managed by `kimevo init`/)
    expect(readText(root, '.kimevo/decisions/TEMPLATE.md')).toMatch(/^---\n/) // copied into records: no header
    write(root, '.kimevo/ontology/README.md', 'old version')
    expect(changed(init(root))).toEqual(['.kimevo/ontology/README.md'])
    expect(readText(root, '.kimevo/ontology/README.md')).toContain('## What the check enforces')
  })

  it('leaves a tracked AGENTS.md alone and says so', () => {
    const root = repo({ 'AGENTS.md': '# Team rules\n' })
    const plan = init(root)
    expect(changed(plan)).not.toContain('AGENTS.md')
    expect(plan.notes.join('\n')).toContain('AGENTS.md is tracked')
    expect(readText(root, 'AGENTS.md')).toBe('# Team rules\n')
  })

  it('keeps existing settings and adds the hooks after them', () => {
    const root = repo()
    write(root, '.claude/settings.local.json', JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }))
    init(root)
    const settings = JSON.parse(readText(root, '.claude/settings.local.json')) as Settings
    expect(settings.permissions).toEqual({ allow: ['Bash(ls)'] })
    expect(hasCurrentKimevoHooks(settings)).toBe(true)
  })

  it('refuses settings it cannot parse', () => {
    const root = repo()
    write(root, '.claude/settings.local.json', '{ nope')
    expect(planInit(root, {}).errors).toEqual(['.claude/settings.local.json is not valid JSON; fix it and re-run'])
  })

  it('puts .kimevo in the main checkout when run from a worktree', () => {
    const root = repo()
    const worktree = path.join(root, '.claude', 'worktrees', 'x')
    git(root, 'worktree', 'add', '-q', worktree, '-b', 'x')
    const plan = init(worktree)
    expect(plan.target).toBe(root)
    expect(existsSync(path.join(root, '.kimevo', 'config.json'))).toBe(true)
    expect(load(worktree)?.kimevoDir).toBe(path.join(root, '.kimevo'))
  })

  it('writes only what the chosen agents need', () => {
    const root = repo()
    init(root, { agents: ['agents-md'] })
    expect(existsSync(path.join(root, 'CLAUDE.local.md'))).toBe(false)
    expect(existsSync(path.join(root, '.claude', 'settings.local.json'))).toBe(false)
    expect(readText(root, '.kimevo/AGENTS.md')).not.toContain('Claude Code runs')
  })
})

describe('kimevo init, tracked mode', () => {
  it('uses the shared files and leaves .kimevo committable', () => {
    const root = repo({ 'CLAUDE.md': '# Project\n' })
    const plan = init(root, { visibility: 'tracked', base: 'origin/develop' })
    expect(changed(plan)).toEqual(expect.arrayContaining(['.claude/settings.json', 'AGENTS.md', 'CLAUDE.md']))
    expect(changed(plan)).not.toContain('.git/info/exclude')
    expect(readText(root, 'CLAUDE.md')).toMatch(/^# Project\n\n<!-- kimevo:start/)
    expect(readText(root, '.kimevo/AGENTS.md')).toContain('cite it by path')
    expect(JSON.parse(readText(root, '.kimevo/config.json')).baseRefs).toEqual(['origin/develop', 'develop'])
    expect(git(root, 'status', '--porcelain')).toContain('.kimevo/')
  })

  it('refuses a flag that contradicts the config, and switches mode once the config says so', () => {
    const root = repo()
    init(root)
    expect(planInit(root, { visibility: 'tracked' }).errors[0]).toContain('set "visibility": "tracked"')
    write(root, '.kimevo/config.json', JSON.stringify({ visibility: 'tracked' }))
    const plan = init(root)
    expect(changed(plan)).toEqual(
      expect.arrayContaining(['.claude/settings.json', '.claude/settings.local.json', '.git/info/exclude', 'CLAUDE.local.md', 'CLAUDE.md'])
    )
    // Files that held only Kimevo's part are deleted; the user's own content stays.
    expect(existsSync(path.join(root, 'CLAUDE.local.md'))).toBe(false)
    expect(existsSync(path.join(root, '.claude/settings.local.json'))).toBe(false)
    expect(readText(root, '.git/info/exclude')).not.toContain('kimevo:start')
    expect(problems(diagnose(load(root)!, '/usr/local/bin/kimevo'))).toEqual([])
  })

  it('keeps what the user wrote in a local file when switching to tracked', () => {
    const root = repo()
    write(root, '.claude/settings.local.json', JSON.stringify({ env: { A: '1' } }))
    write(root, 'CLAUDE.local.md', '# Mine\n')
    init(root)
    write(root, '.kimevo/config.json', JSON.stringify({ visibility: 'tracked' }))
    init(root)
    expect(JSON.parse(readText(root, '.claude/settings.local.json'))).toEqual({ env: { A: '1' } })
    expect(readText(root, 'CLAUDE.local.md').trim()).toBe('# Mine')
  })
})

describe('kimevo init arguments', () => {
  const quietly = (run: () => number): number => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      return run()
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  }

  it('prints usage for --help and refuses unknown arguments, writing nothing', () => {
    const root = repo()
    expect(quietly(() => initCommand(['--help'], root))).toBe(0)
    expect(quietly(() => initCommand(['--trackd'], root))).toBe(1)
    expect(quietly(() => initCommand(['tracked'], root))).toBe(1)
    expect(existsSync(path.join(root, '.kimevo'))).toBe(false)
    expect(quietly(() => initCommand(['--agents', 'claude', '--base', 'main', '--dry-run'], root))).toBe(0)
  })
})

describe('kimevo doctor', () => {
  it('reports what is missing or stale', () => {
    const root = repo()
    init(root)
    write(root, '.claude/settings.local.json', '{}')
    write(root, '.kimevo/config.json', JSON.stringify({ visibility: 'local', size: { warn: 10 }, verify: { full: [{ name: 'x', command: ['no-such-tool-kimevo'] }] } }))
    expect(problems(diagnose(load(root)!, null))).toEqual([
      'FAIL kimevo is not on PATH, so every hook skips silently: npm i -g kimevo (or npm link in the Kimevo repo)',
      'WARN instructions: .kimevo/AGENTS.md is out of date with the config, RULES.md or the ontology; re-run kimevo init',
      'FAIL claude: no Kimevo hooks in .claude/settings.local.json; re-run kimevo init',
      'FAIL verify: not on PATH: no-such-tool-kimevo',
    ])
  })
})
