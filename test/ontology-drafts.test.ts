import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { bootstrapCommand, checkProblems } from '../src/bootstrap/command'
import { type Kimevo, load } from '../src/config'
import { applyPlan, planInit } from '../src/init/init'
import { ontologyOf, queryCommand } from '../src/ontology/command'
import { checkOntologyDrafts, draftsCommand, draftsDir, loadDrafts } from '../src/ontology/drafts'
import { emptyListFiles } from '../src/ontology/model'

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

const read = (root: string, file: string): string => readFileSync(path.join(root, file), 'utf8')

const roots: string[] = []
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

const ORDER = `id: order
name: Order
definition: A purchase.
anchors: [src/orders.ts#ORDER_MACHINE]
stored_in: [orders]
relations:
  - { type: uses, target: payments }
states: [{ id: open }, { id: paid }]
initial: [open]
transitions:
  - { id: pay, from: [open], to: paid, actors: [clerk, customer], anchors: [src/orders.ts#pay] }
`

/** A repo with code and SQL, set up, with a live actor and a set of drafts. */
function setUp(): Kimevo {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-odraft-')))
  roots.push(root)
  git(root, 'init', '-q', '-b', 'main')
  write(root, 'src/orders.ts', 'export const ORDER_MACHINE = { pay: {} }\nexport function invoice() {}\n')
  write(root, 'schema.sql', 'CREATE TABLE orders (id int); CREATE TABLE invoices (id int);')
  applyPlan(planInit(root, {}))
  const kimevo = load(root)!
  write(kimevo.kimevoDir, 'ontology/actors.yaml', '# people\n- id: customer\n  name: Customer\n  definition: Buys things.\n')
  write(kimevo.kimevoDir, 'ontology/drafts/entities/order.yaml', ORDER)
  write(
    kimevo.kimevoDir,
    'ontology/drafts/entities/invoice.yaml',
    'id: invoice\nname: Invoice\ndefinition: A bill.\nanchors: [src/orders.ts#invoice]\nstored_in: [invoices]\nrelations: [{ type: belongs_to, target: order }]\n'
  )
  write(kimevo.kimevoDir, 'ontology/drafts/actors.yaml', '- id: clerk\n  name: Clerk\n  definition: Staff at the till.\n  avoid: [cashier]\n')
  write(kimevo.kimevoDir, 'ontology/drafts/integrations.yaml', '- id: payments\n  name: Payments\n  definition: Takes money.\n  anchors: [src/orders.ts]\n')
  return kimevo
}

describe('ontology drafts', () => {
  it('check out together with the live ontology they will join', () => {
    expect(checkOntologyDrafts(setUp())).toEqual([])
  })

  it('report ids already live, broken anchors and the entity cap', () => {
    const kimevo = setUp()
    write(kimevo.kimevoDir, 'ontology/drafts/actors.yaml', '- id: customer\n  name: C\n  definition: x\n- id: clerk\n  name: Clerk\n  definition: y\n')
    write(kimevo.kimevoDir, 'ontology/drafts/entities/invoice.yaml', 'id: invoice\nname: Invoice\ndefinition: A bill.\nanchors: [src/orders.ts#bill]\n')
    const capped = { ...kimevo, config: { ...kimevo.config, bootstrap: { ...kimevo.config.bootstrap, maxEntities: 1 } } }
    expect(checkOntologyDrafts(capped)).toEqual([
      'actor customer: already in the live ontology; edit it there by hand',
      'entity invoice: anchor src/orders.ts#bill: src/orders.ts does not declare "bill"',
      '2 drafted entities, past the cap of 1 (bootstrap.maxEntities); keep the most central',
    ])
  })

  it('accept an entity only after the drafted entities it relates to, bringing its actors and integrations', () => {
    const kimevo = setUp()
    expect(draftsCommand(kimevo, 'accept', 'invoice')).toBe(1)
    expect(existsSync(path.join(kimevo.kimevoDir, 'ontology/entities/invoice.yaml'))).toBe(false)

    expect(draftsCommand(kimevo, 'accept', 'order')).toBe(0)
    expect(read(kimevo.kimevoDir, 'ontology/entities/order.yaml')).toBe(ORDER)
    const actors = read(kimevo.kimevoDir, 'ontology/actors.yaml')
    expect(actors).toContain('# people') // the live file keeps its comments
    expect(ontologyOf(kimevo).actors.map((actor) => actor.id)).toEqual(['customer', 'clerk'])
    expect(ontologyOf(kimevo).integrations.map((integration) => integration.id)).toEqual(['payments'])
    expect(existsSync(path.join(kimevo.kimevoDir, 'ontology/drafts/actors.yaml'))).toBe(false)
    expect(read(kimevo.kimevoDir, 'AGENTS.md')).toContain('- **Order**: A purchase.')

    expect(draftsCommand(kimevo, 'accept', 'invoice')).toBe(0)
    expect(loadDrafts(kimevo).entities).toEqual([])
  })

  it('accept --all takes everything in a workable order; reject deletes one entry', () => {
    const kimevo = setUp()
    expect(draftsCommand(kimevo, 'reject', 'clerk')).toBe(0)
    expect(loadDrafts(kimevo).actors).toEqual([])
    write(kimevo.kimevoDir, 'ontology/drafts/actors.yaml', '- id: clerk\n  name: Clerk\n  definition: Staff.\n')
    expect(draftsCommand(kimevo, 'accept', '--all')).toBe(0)
    expect(ontologyOf(kimevo).entities.map((entity) => entity.id)).toEqual(['invoice', 'order'])
    expect(checkOntologyDrafts(kimevo)).toEqual([])
  })

  it('refuse an entry that would break the live ontology', () => {
    const kimevo = setUp()
    write(kimevo.kimevoDir, 'ontology/drafts/entities/order.yaml', ORDER.replace('[orders]', '[carts]'))
    expect(draftsCommand(kimevo, 'accept', 'order')).toBe(1)
    expect(ontologyOf(kimevo).entities).toEqual([])
  })
})

describe('kimevo bootstrap --only ontology', () => {
  it('gathers the code graph, briefs only that part, and checks only its drafts', () => {
    const kimevo = setUp()
    expect(bootstrapCommand(kimevo, ['--only', 'ontology'])).toBe(0)
    const sources = JSON.parse(read(kimevo.kimevoDir, 'bootstrap/sources.json')) as { parts: string[]; graph: { tables: { name: string }[] } }
    expect(sources.parts).toEqual(['ontology'])
    expect(sources.graph.tables.map((table) => table.name)).toEqual(['invoices', 'orders'])
    const brief = read(kimevo.kimevoDir, 'bootstrap/BRIEF.md')
    expect(brief).toContain('## 1. Draft the ontology in `.kimevo/ontology/drafts/`')
    expect(brief).toContain('## 2. Check, then hand over')
    expect(brief).not.toContain('RULES.draft.md`, then')
    expect(bootstrapCommand(kimevo, ['check'])).toBe(0) // no RULES.draft.md needed
    expect(checkProblems(kimevo, ['rules'])).toEqual(['rules: nothing drafted; draft it, or say why under "## rules" in .kimevo/bootstrap/SKIPPED.md'])
    expect(bootstrapCommand(kimevo, ['--only', 'rules,nope'])).toBe(1)
  })
})

describe('drafts that share an id across kinds', () => {
  it('accept the entity and the actor of the same id, and reject one kind by name', () => {
    const kimevo = setUp()
    write(kimevo.kimevoDir, 'ontology/drafts/actors.yaml', '- id: clerk\n  name: Clerk\n  definition: Staff.\n- id: order\n  name: Order desk\n  definition: Takes orders.\n')
    expect(checkOntologyDrafts(kimevo)).toEqual([])
    expect(draftsCommand(kimevo, 'reject', 'actor:order')).toBe(0)
    expect(loadDrafts(kimevo).actors.map((actor) => actor.id)).toEqual(['clerk'])
    expect(loadDrafts(kimevo).entities.map((entity) => entity.id)).toEqual(['invoice', 'order'])
    write(kimevo.kimevoDir, 'ontology/drafts/actors.yaml', '- id: clerk\n  name: Clerk\n  definition: Staff.\n- id: order\n  name: Order desk\n  definition: Takes orders.\n')
    expect(draftsCommand(kimevo, 'accept', '--all')).toBe(0)
    expect(ontologyOf(kimevo).actors.map((actor) => actor.id)).toEqual(['customer', 'clerk', 'order'])
    expect(ontologyOf(kimevo).entities.map((entity) => entity.id)).toEqual(['invoice', 'order'])
  })
})

describe('empty list files', () => {
  it('are named so they can be deleted', () => {
    const kimevo = setUp()
    write(kimevo.kimevoDir, 'ontology/drafts/integrations.yaml', '[]\n')
    write(kimevo.kimevoDir, 'ontology/actors.yaml', '')
    expect(emptyListFiles(draftsDir(kimevo))).toEqual(['integrations.yaml'])
    expect(emptyListFiles(path.join(kimevo.kimevoDir, 'ontology'))).toEqual(['actors.yaml'])
  })
})

describe('kimevo q --drafts', () => {
  it('finds a drafted entity only when asked, and marks it as a draft', () => {
    const kimevo = setUp()
    const out: string[] = []
    const log = jest.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line))
    try {
      expect(queryCommand(kimevo, ['invoice'])).toBe(1)
      expect(out.join('\n')).not.toContain('[draft')
      out.length = 0
      expect(queryCommand(kimevo, ['invoice', '--drafts'])).toBe(0)
      expect(out.join('\n')).toMatch(/^\[draft: not reviewed yet; agents do not rely on it\]\nEntity: Invoice \(invoice\)/)
      out.length = 0
      expect(queryCommand(kimevo, ['customer', '--drafts'])).toBe(0) // live: no mark
      expect(out.join('\n')).not.toContain('[draft')
    } finally {
      log.mockRestore()
    }
  })
})
