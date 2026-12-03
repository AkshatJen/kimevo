import { DEFAULTS } from '../src/config'
import { changedLines, domainOf, editLines, judge, lineDelta, sizeRules, sizeVerdict } from '../src/size'

const rules = sizeRules({
  ...DEFAULTS,
  size: {
    ...DEFAULTS.size,
    domains: [
      ['apps/web/', 'web'],
      ['apps/api/', 'backend'],
      ['infra/', 'infra'],
    ],
  },
})

describe('domainOf', () => {
  it('maps a file to its area of the repo', () => {
    expect(domainOf('apps/web/src/page.tsx', rules)).toBe('web')
    expect(domainOf('apps/api/src/main.ts', rules)).toBe('backend')
    expect(domainOf('infra/lib/stack.ts', rules)).toBe('infra')
  })

  it('gives tests, docs, root config and lock files no domain', () => {
    expect(domainOf('test/orders.test.ts', rules)).toBeUndefined()
    expect(domainOf('apps/web/README.md', rules)).toBeUndefined()
    expect(domainOf('package.json', rules)).toBeUndefined()
    expect(domainOf('apps/web/package-lock.json', rules)).toBeUndefined()
  })
})

describe('lineDelta', () => {
  it('counts added plus removed whole lines', () => {
    expect(lineDelta('', 'a\nb\nc')).toBe(3)
    expect(lineDelta('a\nb', 'a\nB')).toBe(2)
    expect(lineDelta('a\nb\nc', 'a\nc')).toBe(1)
    expect(lineDelta('a\na', 'a')).toBe(1)
  })
})

describe('editLines', () => {
  it('sizes Write against the file as it is now', () => {
    expect(editLines('Write', { content: 'a\nb\nc' }, undefined)).toBe(3)
    expect(editLines('Write', { content: 'a\nb\nc' }, 'a\nb')).toBe(1)
  })

  it('sizes Edit and MultiEdit by their replacements', () => {
    expect(editLines('Edit', { old_string: 'x', new_string: 'x\ny' }, 'x')).toBe(1)
    expect(editLines('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { new_string: 'c' }] }, '')).toBe(3)
  })
})

describe('judge', () => {
  const backend = ['apps/api/src/a.ts', 'test/a.test.ts']

  it('allows an edit that stays under the limit, in the same domain', () => {
    expect(judge({ lines: 100, files: backend }, 'apps/api/src/b.ts', 50, rules)).toEqual({ allow: true })
  })

  it('denies an edit that crosses the line limit', () => {
    expect(judge({ lines: rules.max - 10, files: backend }, 'apps/api/src/b.ts', 11, rules).allow).toBe(false)
  })

  it('allows an edit that crosses the limit only in files that do not count', () => {
    expect(judge({ lines: rules.max, files: backend }, 'package-lock.json', 500, rules).allow).toBe(true)
  })

  it('denies bringing a second domain into the branch', () => {
    expect(judge({ lines: 100, files: backend }, 'apps/web/src/page.tsx', 5, rules)).toMatchObject({ allow: false })
  })

  it('lets files of no domain go with any PR, and a fresh branch take any domain', () => {
    expect(judge({ lines: 100, files: backend }, 'test/b.test.ts', 5, rules).allow).toBe(true)
    expect(judge({ lines: 0, files: [] }, 'apps/web/src/page.tsx', 5, rules).allow).toBe(true)
  })

  it('keeps editing within domains a branch already has', () => {
    const mixed = [...backend, 'apps/web/src/page.tsx']
    expect(judge({ lines: 100, files: mixed }, 'apps/web/src/other.tsx', 5, rules).allow).toBe(true)
  })

  it('has no domain rule without domains, and no size rule with max 0', () => {
    const open = sizeRules({ ...DEFAULTS, size: { ...DEFAULTS.size, max: 0 } })
    expect(judge({ lines: 10_000, files: ['apps/api/a.ts'] }, 'apps/web/b.ts', 500, open).allow).toBe(true)
  })
})

describe('changedLines', () => {
  it('adds added and removed lines, skipping binaries, lock files and generated code', () => {
    const numstat = [
      '10\t5\tapps/web/src/page.tsx',
      '3\t0\tlibs/a.ts',
      '-\t-\tapps/web/public/logo.png',
      '900\t900\tpackage-lock.json',
      '50\t0\tapps/web/yarn.lock',
      '40\t40\tlibs/x/generated/client.ts',
    ].join('\n')
    expect(changedLines(numstat, rules)).toBe(18)
  })
})

describe('ignoredPaths', () => {
  it('leave knowledge and agent files out of the count', () => {
    const numstat = '10\t0\tsrc/a.ts\n126\t0\t.kimevo/ontology/README.md\n43\t0\t.claude/settings.json\n5\t0\tdocs/.kimevo/x.ts\n'
    expect(changedLines(numstat, sizeRules(DEFAULTS))).toBe(15)
    expect(changedLines(numstat, sizeRules({ ...DEFAULTS, ignoredPaths: [] }))).toBe(184)
  })
})

describe('sizeVerdict', () => {
  it('warns past warn, fails past max', () => {
    expect(sizeVerdict(rules.warn, rules)).toBeUndefined()
    expect(sizeVerdict(rules.warn + 1, rules)?.failed).toBe(false)
    expect(sizeVerdict(rules.max + 1, rules)?.failed).toBe(true)
  })
})
