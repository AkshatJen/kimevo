import { declaredSymbols, hasSymbol, hasTestTitle, testTitles } from '../src/decisions/anchors'
import {
  checkRecords,
  listOf,
  overdueRecords,
  parseRecord,
  pendingSkipped,
  readyToConfirm,
  recordsTouchedBy,
  type RepoReader,
} from '../src/decisions/records'

const CODE = `
export function cancelOrder() {}
export const ORDER_MACHINE = { actions: { refund: {} } }
type Shape = { field: string }
`

const TESTS = `
describe('cancelOrder', () => {
  it('refunds a paid order', () => {})
  test.each([1])('runs each %s', () => {})
})
`

/** A repo of two files: code and its tests. */
const repo: RepoReader = {
  exists: (file) => file === 'src/orders.ts' || file === 'test/orders.test.ts',
  read: (file) => (file === 'src/orders.ts' ? CODE : TESTS),
}

const VALID = `status: accepted # a comment
type: invariant
decided: 2026-04-01
anchors:
  - src/orders.ts#cancelOrder
evidence:
  - test/orders.test.ts > cancelOrder > refunds a paid order`

const WITHOUT_EVIDENCE = VALID.split('\nevidence:')[0] ?? ''

function record(
  file: string,
  frontMatter: string,
  title = '# A title'
): ReturnType<typeof parseRecord> {
  return parseRecord(file, `---\n${frontMatter}\n---\n\n${title}\n`)
}

function check(frontMatter: string): string[] {
  return checkRecords([record('decisions/confirmed/0001-cancel.md', frontMatter)], repo)
}

describe('parseRecord', () => {
  it('reads scalars, lists, comments and the title', () => {
    const parsed = record('decisions/confirmed/0001-cancel.md', VALID)
    expect(parsed.id).toBe('0001')
    expect(parsed.title).toBe('A title')
    expect(parsed.fields.status).toBe('accepted')
    expect(parsed.fields.anchors).toEqual(['src/orders.ts#cancelOrder'])
  })

  it('keeps a hash that does not start a comment, as in PR numbers', () => {
    const parsed = record('decisions/confirmed/0001-a.md', 'sources:\n  - PR #902 (title) # note')
    expect(parsed.fields.sources).toEqual(['PR #902 (title)'])
  })

  it('reads a file without front matter as having no fields', () => {
    expect(parseRecord('decisions/confirmed/0001-x.md', '# Only a title\n').fields).toEqual({})
  })
})

describe('declaredSymbols', () => {
  it('finds functions, variables, nested object keys and type members', () => {
    const symbols = declaredSymbols('a.ts', CODE)
    for (const name of [
      'cancelOrder',
      'ORDER_MACHINE',
      'refund',
      'Shape',
      'field',
    ]) {
      expect(symbols.has(name)).toBe(true)
    }
    expect(symbols.has('deleteOrder')).toBe(false)
  })
})

describe('testTitles', () => {
  it('finds describe, it and test.each titles', () => {
    expect([...testTitles('a.test.ts', TESTS)].sort()).toEqual([
      'cancelOrder',
      'refunds a paid order',
      'runs each %s',
    ])
  })
})

describe('checkRecords', () => {
  it('accepts a record whose anchors and evidence resolve', () => {
    expect(check(VALID)).toEqual([])
  })

  it('rejects an anchor to a symbol the file no longer declares', () => {
    expect(check(VALID.replace('#cancelOrder', '#voidOrder'))).toEqual([
      'decisions/confirmed/0001-cancel.md: anchor src/orders.ts#voidOrder: src/orders.ts does not declare "voidOrder"',
    ])
  })

  it('rejects an anchor to a file that does not exist', () => {
    expect(check(VALID.replace('src/orders.ts#', 'src/moved.ts#'))).toEqual([
      'decisions/confirmed/0001-cancel.md: anchor src/moved.ts#cancelOrder: src/moved.ts does not exist',
    ])
  })

  it('rejects evidence naming a test that does not exist', () => {
    const errors = check(VALID.replace('refunds a paid order', 'refunds'))
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/has no test titled "refunds"/)
  })

  it('rejects an accepted invariant without evidence', () => {
    expect(check(WITHOUT_EVIDENCE)).toEqual([
      'decisions/confirmed/0001-cancel.md: an accepted invariant needs evidence: a test that fails if the invariant breaks',
    ])
  })

  it('takes a decided date or unknown, nothing else', () => {
    expect(check(VALID.replace('2026-04-01', 'unknown'))).toEqual([])
    expect(check(VALID.replace('2026-04-01', 'YYYY-MM-DD'))).toEqual([
      'decisions/confirmed/0001-cancel.md: decided "YYYY-MM-DD" must be a date (YYYY-MM-DD) or unknown',
    ])
  })

  it('accepts a decision without evidence', () => {
    expect(check(WITHOUT_EVIDENCE.replace('type: invariant', 'type: decision'))).toEqual([])
  })

  it('rejects missing keys, unknown values, a missing title, a bad file name and a loose record', () => {
    const errors = checkRecords(
      [record('decisions/email.md', 'status: done\ntype: idea', '')],
      repo
    )
    for (const expected of [
      /file name/,
      /must be in confirmed\/ or pending\//,
      /Title/,
      /missing "decided"/,
      /missing "anchors"/,
      /status "done"/,
      /type "idea"/,
    ]) {
      expect(errors.some((error) => expected.test(error))).toBe(true)
    }
  })

  it('rejects two records with the same number', () => {
    const errors = checkRecords(
      [
        record('decisions/confirmed/0001-a.md', VALID),
        record('decisions/confirmed/0001-b.md', VALID),
      ],
      repo
    )
    expect(errors).toEqual([
      'decisions/confirmed/0001-b.md: number 0001 is used by another record',
    ])
  })

  it('accepts supersedes and superseded_by that point at each other', () => {
    const old = record(
      'decisions/confirmed/0001-old.md',
      `${VALID.replace('status: accepted', 'status: superseded')}\nsuperseded_by: 0002`
    )
    const replacement = record('decisions/confirmed/0002-new.md', `${VALID}\nsupersedes: 0001`)
    expect(checkRecords([old, replacement], repo)).toEqual([])
  })

  it('rejects a supersedes that the old record does not point back at', () => {
    const old = record('decisions/confirmed/0001-old.md', VALID)
    const replacement = record('decisions/confirmed/0002-new.md', `${VALID}\nsupersedes: 0001`)
    expect(checkRecords([old, replacement], repo)).toEqual([
      'decisions/confirmed/0002-new.md: supersedes 0001, but decisions/confirmed/0001-old.md does not say superseded_by: 0002',
    ])
  })

  it('rejects a superseded record that does not name its replacement', () => {
    expect(check(VALID.replace('status: accepted', 'status: superseded'))).toEqual([
      'decisions/confirmed/0001-cancel.md: a superseded record must name the record that replaced it in "superseded_by"',
    ])
  })
})

describe('pending records', () => {
  const broken = VALID.replace('#cancelOrder', '#voidOrder')
  const pending = record('decisions/pending/0002-new.md', broken)

  it('skips the anchors and evidence of a pending record this branch does not touch', () => {
    expect(checkRecords([pending], repo)).toEqual([])
    expect(pendingSkipped([pending], new Set()).map((each) => each.id)).toEqual(['0002'])
  })

  it('checks the anchors and evidence of a pending record this branch touches', () => {
    expect(checkRecords([pending], repo, new Set([pending.file]))).toEqual([
      'decisions/pending/0002-new.md: anchor src/orders.ts#voidOrder: src/orders.ts does not declare "voidOrder"',
    ])
  })

  it('still checks the front matter of an untouched pending record', () => {
    const bad = record('decisions/pending/0002-new.md', broken.replace('status: accepted', 'status: done'))
    expect(checkRecords([bad], repo)).toEqual([
      'decisions/pending/0002-new.md: status "done" is not one of proposed, accepted, superseded',
    ])
  })

  it('always checks a confirmed record', () => {
    expect(checkRecords([record('decisions/confirmed/0001-a.md', broken)], repo)).toHaveLength(1)
  })

  it('reports a pending record as ready to confirm once it resolves, and never a confirmed one', () => {
    const resolves = record('decisions/pending/0003-merged.md', VALID)
    const confirmed = record('decisions/confirmed/0001-a.md', VALID)
    expect(
      readyToConfirm([pending, resolves, confirmed], repo).map((each) => each.id)
    ).toEqual(['0003'])
  })
})

describe('overdueRecords', () => {
  it('lists live records past their review date', () => {
    const due = record('decisions/confirmed/0001-a.md', `${VALID}\nreview_by: 2026-01-01`)
    const notDue = record('decisions/confirmed/0002-b.md', `${VALID}\nreview_by: 2027-01-01`)
    expect(overdueRecords([due, notDue], '2026-06-01').map((each) => each.id)).toEqual(['0001'])
  })
})

describe('recordsTouchedBy', () => {
  it('lists the records anchored in a changed file', () => {
    const anchored = record('decisions/confirmed/0001-a.md', VALID)
    expect(recordsTouchedBy([anchored], ['src/orders.ts']).map((each) => each.id)).toEqual([
      '0001',
    ])
    expect(recordsTouchedBy([anchored], ['src/other.ts'])).toEqual([])
  })
})

describe('language fallback', () => {
  it('parses TS/JS files and matches text in any other file', () => {
    expect(hasSymbol('a.ts', 'const x = "cancelOrder"', 'cancelOrder')).toBe(false)
    expect(hasSymbol('a.py', 'def cancel_order():', 'cancel_order')).toBe(true)
    expect(hasSymbol('a.py', 'def cancel_order():', 'void_order')).toBe(false)
    expect(hasTestTitle('test_orders.py', 'def test_refunds_paid_order():', 'test_refunds_paid_order')).toBe(true)
    expect(hasTestTitle('a.test.ts', "// refunds a paid order", 'refunds a paid order')).toBe(false)
  })
})

describe('listOf', () => {
  it('reads block lists, inline lists, an empty [] and none', () => {
    expect(listOf(['a', 'b'])).toEqual(['a', 'b'])
    expect(listOf('[]')).toEqual([])
    expect(listOf('[a.ts, b.ts]')).toEqual(['a.ts', 'b.ts'])
    expect(listOf('none')).toEqual([])
    expect(listOf('a.ts')).toEqual(['a.ts'])
  })
})
