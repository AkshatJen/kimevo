import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { bootstrapCommand, checkProblems, conflictProblems } from '../src/bootstrap/command'
import { classify, type Sources } from '../src/bootstrap/gather'
import { type Kimevo, load } from '../src/config'
import { checkCommand } from '../src/decisions/check'
import { checkDrafts, draftCommand, nextNumber } from '../src/decisions/drafts'
import { checkRecords, parseRecord, type RepoReader } from '../src/decisions/records'
import { diagnose } from '../src/init/doctor'
import { applyPlan, planInit } from '../src/init/init'
import { rulesCommand } from '../src/rules/command'
import { checkRules, embeddable, parseRules } from '../src/rules/rules'

const DOCS: Record<string, string> = {
  'GUIDE.md': '# Guide\n\n## Naming\n\nFiles are kebab-case.\n\n## Error Handling\n\nLog, then throw.\n',
  'src/orders.ts': 'export function cancelOrder() {}\n',
}
const repo: RepoReader = { exists: (file) => file in DOCS, read: (file) => DOCS[file] ?? '' }

describe('parseRules', () => {
  it('reads bullets, joins continuation lines, collects citations and skips code fences', () => {
    const rules = parseRules(
      [
        '# Rules',
        '## Naming',
        '- Files are kebab-case.',
        '  Always. (source: GUIDE.md#Naming)',
        '* Log before throwing. (source: GUIDE.md#error-handling) (enforced: src/orders.ts#cancelOrder)',
        '```',
        '- not a rule',
        '```',
      ].join('\n')
    )
    expect(rules.map((rule) => [rule.line, rule.citations.map((each) => `${each.kind} ${each.ref}`)])).toEqual([
      [3, ['source GUIDE.md#Naming']],
      [5, ['source GUIDE.md#error-handling', 'enforced src/orders.ts#cancelOrder']],
    ])
  })
})

describe('checkRules', () => {
  it('accepts rules whose citations resolve: heading text, heading slug, code symbol', () => {
    const text = '- A. (source: GUIDE.md#Naming)\n- B. (source: GUIDE.md#error-handling)\n- C. (enforced: src/orders.ts#cancelOrder)\n'
    expect(checkRules('R', text, repo, 150)).toEqual([])
  })

  it('rejects uncited rules, missing files, headings and symbols, and a file past the cap', () => {
    const text = '- A.\n- B. (source: NOPE.md)\n- C. (source: GUIDE.md#Styling)\n- D. (enforced: src/orders.ts#voidOrder)\n- E. (enforced: src/orders.ts)\n'
    expect(checkRules('R', text, repo, 3)).toEqual([
      'R: 5 lines, past the 3-line cap (rules.maxLines); condense it',
      'R:1: cites nothing; add (source: path#heading) or (enforced: path#setting)',
      'R:2: source NOPE.md: NOPE.md does not exist',
      'R:3: source GUIDE.md#Styling: GUIDE.md has no heading or bold term "Styling"',
      'R:4: enforced src/orders.ts#voidOrder: src/orders.ts does not contain "voidOrder"',
      'R:5: enforced src/orders.ts: name the setting that enforces it, as src/orders.ts#<text in that file>',
    ])
  })
})

describe('citations with parentheses', () => {
  const docs: RepoReader = {
    exists: (file) => file === 'CLAUDE.md',
    read: () => '# Project\n\n## Rules for new code (enforce in reviews)\n',
  }

  it('cites a heading that contains parentheses, as written or by slug', () => {
    const text =
      '- A. (source: CLAUDE.md#Rules for new code (enforce in reviews)) and more (see below).\n' +
      '- B. (source: CLAUDE.md#rules-for-new-code-enforce-in-reviews)\n'
    expect(parseRules(text)[0]?.citations).toEqual([{ kind: 'source', ref: 'CLAUDE.md#Rules for new code (enforce in reviews)' }])
    expect(checkRules('R', text, docs, 150)).toEqual([])
  })
})

describe('record sources', () => {
  const record = (sources: string): ReturnType<typeof parseRecord> =>
    parseRecord(
      'decisions/confirmed/0001-a.md',
      `---\nstatus: accepted\ntype: decision\ndecided: 2026-01-01\nsources:\n${sources}\nanchors:\n  - src/orders.ts#cancelOrder\n---\n\n# A\n`
    )

  it('checks sources written as paths and leaves free text alone', () => {
    expect(checkRecords([record('  - GUIDE.md#Naming\n  - PR #902 (title)\n  - GUIDE.md "Naming" section')], repo)).toEqual([])
    expect(checkRecords([record('  - GUIDE.md#Styling\n  - DOCS.md')], repo)).toEqual([
      'decisions/confirmed/0001-a.md: source GUIDE.md#Styling: GUIDE.md has no heading or bold term "Styling"',
      'decisions/confirmed/0001-a.md: source DOCS.md: DOCS.md does not exist',
    ])
  })
})

describe('embeddable', () => {
  it('drops the title and moves headings one level down', () => {
    expect(embeddable('# Rules\n\n## Naming\n- a (source: x)\n')).toBe('### Naming\n- a (source: x)')
  })
})

describe('classify', () => {
  it('sorts files into instruction files, docs and tool configs, skipping vendored and generated ones', () => {
    expect(
      classify([
        'CLAUDE.md',
        'CODING-GUIDELINES.md',
        '.cursor/rules/style.mdc',
        'README.md',
        'docs/design.md',
        'CHANGELOG.md',
        'node_modules/x/README.md',
        'apps/api/eslint.config.mjs',
        'tsconfig.base.json',
        '.github/workflows/ci.yml',
        'package.json',
        'src/a.ts',
      ])
    ).toEqual({
      instructions: ['CLAUDE.md', 'CODING-GUIDELINES.md', '.cursor/rules/style.mdc'],
      docs: ['README.md', 'docs/design.md'],
      enforced: ['apps/api/eslint.config.mjs', 'tsconfig.base.json', '.github/workflows/ci.yml', 'package.json'],
    })
  })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

const roots: string[] = []
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

/** A repo with a guide, code and a test, set up by `kimevo init` in the given mode. */
function setUp(visibility: 'local' | 'tracked' = 'local'): Kimevo {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-boot-')))
  roots.push(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  write(root, 'package.json', JSON.stringify({ scripts: { test: 'jest' } }))
  write(root, 'CODING-GUIDELINES.md', '# Guidelines\n\n## Naming\n\nFiles are kebab-case.\n')
  write(root, 'docs/design.md', '# Design\n\n## Orders\n\nCancelled paid orders are refunded, because chargebacks cost more.\n')
  write(root, 'src/orders.ts', 'export function cancelOrder() {}\n')
  write(root, 'test/orders.test.ts', "describe('cancelOrder', () => { it('refunds a paid order', () => {}) })\n")
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  const plan = planInit(root, { visibility })
  expect(plan.errors).toEqual([])
  applyPlan(plan)
  return load(root)!
}

const DRAFT = (status = 'proposed'): string => `---
status: ${status}
type: invariant
decided: 2026-01-01
sources:
  - docs/design.md#Orders
anchors:
  - src/orders.ts#cancelOrder
evidence:
  - test/orders.test.ts > cancelOrder > refunds a paid order
---

# A cancelled paid order is refunded
`

function draft(kimevo: Kimevo, name: string, text = DRAFT()): void {
  write(kimevo.decisionsDir, `drafts/${name}`, text)
}

describe('kimevo bootstrap', () => {
  it('indexes the sources and writes the brief, kept out of git', () => {
    const kimevo = setUp('tracked')
    expect(bootstrapCommand(kimevo, [])).toBe(0)
    const sources = JSON.parse(readFileSync(path.join(kimevo.kimevoDir, 'bootstrap', 'sources.json'), 'utf8')) as Sources
    expect(sources.instructions.map((doc) => doc.path)).toEqual(['CODING-GUIDELINES.md'])
    expect(sources.docs.map((doc) => doc.path)).toEqual(['docs/design.md'])
    expect(sources.docs[0]?.headings).toEqual(['# Design', '## Orders'])
    expect(sources.enforced).toEqual([{ path: 'package.json', scripts: { test: 'jest' } }])
    const brief = readFileSync(path.join(kimevo.kimevoDir, 'bootstrap', 'BRIEF.md'), 'utf8')
    expect(brief).toContain('Number them from\n  0001 upward')
    expect(brief).not.toContain('private to this machine') // tracked mode
    expect(git(kimevo.repoRoot, 'status', '--porcelain', '--untracked-files=all')).not.toContain('bootstrap/')
  })

  it('includes untracked instruction files only in local mode', () => {
    const kimevo = setUp('local')
    write(kimevo.repoRoot, '.claude/CLAUDE.md', '# Private rules\n')
    bootstrapCommand(kimevo, [])
    const sources = JSON.parse(readFileSync(path.join(kimevo.kimevoDir, 'bootstrap', 'sources.json'), 'utf8')) as Sources
    expect(sources.instructions.map((doc) => doc.path)).toContain('.claude/CLAUDE.md')
  })
})

describe('draft decision records', () => {
  it('are checked by bootstrap check but never by kimevo decisions check', () => {
    const kimevo = setUp()
    draft(kimevo, '0001-refund.md', DRAFT().replace('#cancelOrder', '#voidOrder'))
    expect(checkCommand(kimevo, [])).toBe(0)
    expect(checkDrafts(kimevo)).toEqual([
      '.kimevo/decisions/drafts/0001-refund.md: anchor src/orders.ts#voidOrder: src/orders.ts does not declare "voidOrder"',
    ])
  })

  it('must be proposed, numbered apart from existing records, and within the cap', () => {
    const kimevo = setUp()
    write(kimevo.decisionsDir, 'confirmed/0001-old.md', DRAFT('accepted'))
    expect(nextNumber(kimevo)).toBe('0002')
    draft(kimevo, '0001-clash.md', DRAFT('accepted'))
    const problems = checkDrafts({ ...kimevo, config: { ...kimevo.config, bootstrap: { ...kimevo.config.bootstrap, maxDrafts: 0 } } })
    expect(problems).toEqual([
      '.kimevo/decisions/drafts/0001-clash.md: a draft\'s status must be "proposed" until it is accepted',
      '.kimevo/decisions/drafts/0001-clash.md: number 0001 is already used by a confirmed or pending record',
      '1 drafts, past the cap of 0 (bootstrap.maxDrafts); keep the most valuable',
    ])
  })

  it('accept moves a checked draft to confirmed as accepted; reject deletes it', () => {
    const kimevo = setUp()
    draft(kimevo, '0001-refund.md')
    draft(kimevo, '0002-other.md', DRAFT().replace('# A cancelled', '# Another'))
    expect(draftCommand(kimevo, 'accept', '1')).toBe(0)
    const accepted = readFileSync(path.join(kimevo.decisionsDir, 'confirmed', '0001-refund.md'), 'utf8')
    expect(accepted).toContain('status: accepted')
    expect(existsSync(path.join(kimevo.decisionsDir, 'drafts', '0001-refund.md'))).toBe(false)
    expect(checkCommand(kimevo, [])).toBe(0)
    expect(draftCommand(kimevo, 'reject', '0002')).toBe(0)
    expect(existsSync(path.join(kimevo.decisionsDir, 'drafts', '0002-other.md'))).toBe(false)
  })

  it('accept refuses a draft that does not check out', () => {
    const kimevo = setUp()
    draft(kimevo, '0001-refund.md', DRAFT().replace('#cancelOrder', '#voidOrder'))
    expect(draftCommand(kimevo, 'accept', '1')).toBe(1)
    expect(existsSync(path.join(kimevo.decisionsDir, 'drafts', '0001-refund.md'))).toBe(true)
  })
})

describe('kimevo rules accept', () => {
  const RULES = '# Rules\n\n## Naming\n\n- Files are kebab-case. (source: CODING-GUIDELINES.md#Naming)\n'

  it('makes the checked draft RULES.md and inlines it for every agent', () => {
    const kimevo = setUp()
    write(kimevo.kimevoDir, 'RULES.draft.md', RULES)
    expect(bootstrapCommand(kimevo, ['check'])).toBe(1) // decisions and ontology drafted nothing, and say nothing
    write(kimevo.kimevoDir, 'bootstrap/SKIPPED.md', '## decisions\n\nNo source gives a reason for any choice.\n\n## ontology\n')
    expect(checkProblems(kimevo, ['decisions', 'ontology'])).toEqual([
      'ontology: nothing drafted; draft it, or say why under "## ontology" in .kimevo/bootstrap/SKIPPED.md',
    ])
    write(kimevo.kimevoDir, 'bootstrap/SKIPPED.md', '## decisions\n\nNo source gives a reason.\n\n## Ontology\n\nNo domain code yet.\n')
    expect(bootstrapCommand(kimevo, ['check'])).toBe(0)
    expect(rulesCommand(kimevo, 'accept', [])).toBe(0)
    expect(existsSync(path.join(kimevo.kimevoDir, 'RULES.draft.md'))).toBe(false)
    const agents = readFileSync(path.join(kimevo.kimevoDir, 'AGENTS.md'), 'utf8')
    expect(agents).toContain('## Rules')
    expect(agents).toContain('### Naming\n\n- Files are kebab-case. (source: CODING-GUIDELINES.md#Naming)')
    expect(rulesCommand(kimevo, 'check', [])).toBe(0)
    expect(diagnose(load(kimevo.repoRoot)!, '/usr/local/bin/kimevo').filter((each) => each.message.startsWith('instructions'))).toEqual([
      { level: 'PASS', message: 'instructions: .kimevo/AGENTS.md current' },
    ])
  })

  it('refuses a draft whose rules do not cite resolvable sources', () => {
    const kimevo = setUp()
    write(kimevo.kimevoDir, 'RULES.draft.md', '- Files are kebab-case.\n')
    expect(rulesCommand(kimevo, 'accept', [])).toBe(1)
    expect(existsSync(path.join(kimevo.kimevoDir, 'RULES.md'))).toBe(false)
  })
})

describe('kimevo init re-run', () => {
  it('keeps the agents the repo was set up for', () => {
    const kimevo = setUp()
    const root = kimevo.repoRoot
    applyPlan(planInit(root, { agents: ['agents-md'] }))
    expect(planInit(root, {}).changes).toEqual([])
    expect(existsSync(path.join(root, 'CLAUDE.local.md'))).toBe(false) // it held only Kimevo's pointer
  })
})

describe('CONFLICTS.md', () => {
  it('needs both sides cited, each resolving; absent means none', () => {
    const kimevo = setUp()
    expect(conflictProblems(kimevo)).toEqual([])
    write(
      kimevo.kimevoDir,
      'bootstrap/CONFLICTS.md',
      [
        '# Conflicts',
        '',
        '- Design says paid orders are refunded; the code does nothing. (doc: docs/design.md#Orders) (code: src/orders.ts#cancelOrder)',
        '- One side only. (doc: docs/design.md#Orders)',
        '- Gone. (doc: docs/design.md#Refunds) (code: src/orders.ts#voidOrder)',
        '',
      ].join('\n')
    )
    expect(conflictProblems(kimevo)).toEqual([
      '.kimevo/bootstrap/CONFLICTS.md:4: cite both sides, (doc: path#Heading) and (code: path#symbol)',
      '.kimevo/bootstrap/CONFLICTS.md:5: doc docs/design.md#Refunds: docs/design.md has no heading or bold term "Refunds"',
      '.kimevo/bootstrap/CONFLICTS.md:5: code src/orders.ts#voidOrder: src/orders.ts has no symbol "voidOrder"',
    ])
  })

  it('is asked for in the brief, which also names the verify steps', () => {
    const kimevo = setUp()
    expect(bootstrapCommand(kimevo, [])).toBe(0)
    const brief = readFileSync(path.join(kimevo.kimevoDir, 'bootstrap/BRIEF.md'), 'utf8')
    expect(brief).toContain('`.kimevo/bootstrap/CONFLICTS.md`')
    expect(brief).toContain("repo's own checks:\ntest)")
    expect(brief).toContain('is a rule, not a decision')
  })
})
