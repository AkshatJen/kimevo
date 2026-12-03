import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { type Kimevo, load } from '../src/config'
import { graphqlOperations, openapiOperations } from '../src/graph/api'
import { globToRegExp } from '../src/graph/glob'
import { impactOf } from '../src/graph/impact'
import { lookupStructure, placement } from '../src/graph/lookup'
import { routeOperations } from '../src/graph/routes'
import { applySql, type Table, tablesIn } from '../src/graph/sql'
import { buildStructure, loadStructure, sqlFiles } from '../src/graph/structure'
import { ddlStrings } from '../src/graph/typescript'
import { applyPlan, planInit } from '../src/init/init'
import { ontologyProblems } from '../src/ontology/command'
import { loadOntology } from '../src/ontology/model'
import { otherProjectTests } from '../src/verify'

describe('globToRegExp', () => {
  it('matches ** across folders, * within one', () => {
    expect(globToRegExp('**/*.test.*').test('a/b/c.test.ts')).toBe(true)
    expect(globToRegExp('**/*.test.*').test('c.test.ts')).toBe(true)
    expect(globToRegExp('tests/**').test('tests/api/a.ts')).toBe(true)
    expect(globToRegExp('src/*.ts').test('src/a/b.ts')).toBe(false)
  })
})

describe('applySql', () => {
  it('follows CREATE, ALTER (add, drop, rename) and DROP TABLE in order', () => {
    const tables = new Map<string, Table>()
    applySql(
      tables,
      `-- a dump
       CREATE TABLE public.orders (
         id uuid NOT NULL,
         amount numeric(10, 2),
         CONSTRAINT orders_pkey PRIMARY KEY (id)
       );
       CREATE TABLE IF NOT EXISTS "old_things" (id int);`,
      'schema.sql'
    )
    applySql(tables, 'ALTER TABLE orders ADD COLUMN status text, DROP COLUMN amount; ALTER TABLE old_things RENAME TO things; DROP TABLE IF EXISTS gone;', '002.sql')
    expect([...tables.values()]).toEqual([
      { name: 'orders', columns: ['id', 'status'], source: 'schema.sql' },
      { name: 'things', columns: ['id'], source: 'schema.sql' },
    ])
  })

  it('finds the known tables a SQL string names', () => {
    const known = new Set(['orders', 'customers'])
    expect(tablesIn('SELECT * FROM public.orders o JOIN customers c ON c.id = o.customer_id', known)).toEqual(['orders', 'customers'])
    expect(tablesIn('UPDATE orders SET x = 1; select from where', known)).toEqual(['orders'])
    expect(tablesIn('the orders FROM the shop', known)).toEqual([])
  })
})

describe('API operations', () => {
  it('reads GraphQL root fields, past arguments, directives and descriptions', () => {
    const sdl = `
      """Reads"""
      type Query {
        order(id: ID!): Order # one
        orders(filter: Filter = {}, first: Int): [Order!]! @deprecated(reason: "use search")
      }
      extend type Mutation { placeOrder(input: PlaceOrder!): Order, cancelOrder: Boolean }
      type Order { id: ID! }`
    expect(graphqlOperations(sdl, 'schema.graphql').map((op) => `${op.kind} ${op.name}`)).toEqual([
      'query order',
      'query orders',
      'mutation placeOrder',
      'mutation cancelOrder',
    ])
  })

  it('reads OpenAPI operations by operationId, else method and path', () => {
    const spec = 'openapi: 3.0.0\npaths:\n  /orders:\n    get: { operationId: listOrders }\n    post: {}\n'
    expect(openapiOperations(spec, 'api.yaml').map((op) => op.name)).toEqual(['listOrders', 'POST /orders'])
    expect(openapiOperations('name: not a spec', 'x.yaml')).toEqual([])
  })
})

describe('sqlFiles', () => {
  it('prefers a schema dump, else every .sql file in name order, unless globs say otherwise', () => {
    expect(sqlFiles(['db/schema.sql', 'db/m/001_a.sql'], [])).toEqual(['db/schema.sql'])
    expect(sqlFiles(['b/002_b.sql', 'a/001_a.sql'], [])).toEqual(['a/001_a.sql', 'b/002_b.sql'])
    expect(sqlFiles(['db/schema.sql', 'db/m/001_a.sql'], ['db/m/**'])).toEqual(['db/m/001_a.sql'])
  })
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

const roots: string[] = []
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

/** A workspace repo: an app importing a library by package name and by a tsconfig path alias. */
function workspace(): Kimevo {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-graph-')))
  roots.push(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.com')
  git(root, 'config', 'user.name', 'Test')
  const files: Record<string, string> = {
    '.gitignore': 'node_modules/\n',
    'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@app/*': ['packages/app/src/*'] } } }),
    'schema.sql': 'CREATE TABLE public.orders (id uuid, status text, CONSTRAINT pk PRIMARY KEY (id));',
    'api.graphql': 'type Mutation { placeOrder(input: String): Boolean\n cancelOrder: Boolean }',
    'packages/lib/package.json': JSON.stringify({ name: '@x/lib', main: 'src/index.ts', types: 'src/index.ts' }),
    'packages/lib/src/index.ts': "export function charge() {}\nexport * from './money'\n",
    'packages/lib/src/money.ts': 'export const cents = 1\n',
    'packages/lib/src/__test__/index.test.ts': "import { charge } from '../index'\n",
    'packages/app/package.json': JSON.stringify({ name: '@x/app' }),
    'packages/app/src/orders.ts': [
      "import { charge } from '@x/lib'",
      "import { helper } from '@app/helper'",
      'export function cancelOrder() { return `UPDATE orders SET status = $1 WHERE id = ${1}` }',
      'export const resolvers = { Mutation: { placeOrder: () => charge() } }',
    ].join('\n'),
    'packages/app/src/helper.ts': "export function helper() {}\nconst config = require('./config')\n",
    'packages/app/src/config.ts': 'export default {}\n',
    'packages/app/src/__test__/orders.test.ts': "import { cancelOrder } from '../orders'\n",
  }
  for (const [file, text] of Object.entries(files)) {
    write(root, file, text)
  }
  mkdirSync(path.join(root, 'node_modules', '@x'), { recursive: true })
  symlinkSync(path.join(root, 'packages', 'lib'), path.join(root, 'node_modules', '@x', 'lib'))
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  applyPlan(planInit(root, {}))
  return load(root)!
}

describe('the structural graph of a workspace', () => {
  it('resolves imports by relative path, package name and tsconfig alias, and links SQL and operations', () => {
    const structure = buildStructure(workspace())
    const orders = structure.files['packages/app/src/orders.ts']!
    expect(orders.imports).toEqual([
      { target: 'packages/app/src/helper.ts', names: ['helper'] },
      { target: 'packages/lib/src/index.ts', names: ['charge'] },
    ])
    expect(orders.exports).toEqual(['cancelOrder', 'resolvers'])
    expect(orders.resolvers).toEqual(['cancelOrder', 'placeOrder']) // a map key, and a function named like the op
    expect(orders.tables).toEqual(['orders'])
    expect(orders.package).toBe('@x/app')
    expect(structure.files['packages/app/src/helper.ts']!.imports).toEqual([{ target: 'packages/app/src/config.ts', names: ['*'] }])
    expect(structure.files['packages/lib/src/index.ts']!.imports).toEqual([{ target: 'packages/lib/src/money.ts', names: ['*'] }])
    expect(structure.files['packages/app/src/__test__/orders.test.ts']!.isTest).toBe(true)
    expect(structure.files['packages/app/src/__test__/orders.test.ts']!.resolvers).toEqual([]) // tests never implement ops
    expect(structure.tables.map((table) => table.name)).toEqual(['orders'])
  })

  it('is cached in the checkout\'s git dir and rebuilt when the code changes', () => {
    const kimevo = workspace()
    const first = loadStructure(kimevo)
    expect(existsSync(path.join(kimevo.stateDir, 'kimevo-graph.json'))).toBe(true)
    expect(loadStructure(kimevo).fingerprint).toBe(first.fingerprint)
    write(kimevo.repoRoot, 'packages/app/src/extra.ts', "import { helper } from './helper'\n")
    const rebuilt = loadStructure(kimevo)
    expect(rebuilt.fingerprint).not.toBe(first.fingerprint)
    expect(rebuilt.files['packages/app/src/extra.ts']).toBeDefined()
  })
})

describe('kimevo impact', () => {
  it('finds every test that reaches a file, direct dependents, and the transitive ones by package', () => {
    const kimevo = workspace()
    const impact = impactOf(kimevo, ['packages/lib/src/money.ts'])
    expect(impact.tests).toEqual(['packages/app/src/__test__/orders.test.ts', 'packages/lib/src/__test__/index.test.ts'])
    expect(impact.dependents).toEqual(['packages/lib/src/index.ts'])
    expect(impact.transitiveByPackage).toEqual({ '@x/app': 2, '@x/lib': 1 })
  })

  it('names the operations and tables of the changed code', () => {
    const impact = impactOf(workspace(), ['packages/app/src/orders.ts'])
    expect(impact.operations).toEqual([
      { name: 'cancelOrder', kind: 'mutation', file: 'packages/app/src/orders.ts' },
      { name: 'placeOrder', kind: 'mutation', file: 'packages/app/src/orders.ts' },
    ])
    expect(impact.tables).toEqual([{ name: 'orders', file: 'packages/app/src/orders.ts' }])
    expect(impact.tests).toEqual(['packages/app/src/__test__/orders.test.ts'])
  })

  it('with #symbol, counts only importers of that symbol', () => {
    const kimevo = workspace()
    expect(impactOf(kimevo, ['packages/app/src/helper.ts#helper']).dependents).toEqual(['packages/app/src/orders.ts'])
    expect(impactOf(kimevo, ['packages/app/src/helper.ts#other']).dependents).toEqual([])
  })

  it('tells verify which other projects have tests that reach the change', () => {
    const kimevo = workspace()
    expect(otherProjectTests(kimevo, ['packages/lib/src/money.ts'])).toBe(
      'NOT RUN  1 test file(s) in other projects reach this change (packages/app); `kimevo impact --changed` lists them'
    )
    expect(otherProjectTests(kimevo, ['packages/app/src/orders.ts'])).toBeUndefined()
  })
})

describe('kimevo q with the graph', () => {
  it('answers tables and operations, says where an entity lives, and checks stored_in', () => {
    const kimevo = workspace()
    write(
      kimevo.kimevoDir,
      'ontology/entities/order.yaml',
      'id: order\nname: Order\ndefinition: A purchase.\nanchors: [packages/app/src/orders.ts#cancelOrder]\nstored_in: [orders, invoices]\n'
    )
    const ontology = loadOntology(kimevo.kimevoDir)
    const structure = loadStructure(kimevo)
    expect(placement(ontology.entities[0]!, structure)).toEqual({
      livesIn: ['@x/app (packages/app/src)'],
      operations: ['cancelOrder', 'placeOrder'],
    })
    expect(lookupStructure(structure, ontology, 'orders')).toEqual([
      { kind: 'table', name: 'orders', columns: ['id', 'status'], source: 'schema.sql', usedBy: ['packages/app/src/orders.ts'], entities: ['order'] },
    ])
    expect(lookupStructure(structure, ontology, 'placeOrder')[0]).toMatchObject({ kind: 'operation', implementedIn: ['packages/app/src/orders.ts'], entities: ['order'] })
    expect(ontologyProblems(kimevo)).toEqual(['entity order: stored_in invoices: no such table in the repo\'s SQL'])
  })
})

describe('file-based routes', () => {
  it('names app-router methods and pages-router API files by their URL', () => {
    expect(routeOperations('src/app/api/events/[id]/route.ts', ['GET', 'DELETE', 'dynamic']).map((op) => op.name)).toEqual(['GET /api/events/[id]', 'DELETE /api/events/[id]'])
    expect(routeOperations('app/(shop)/@modal/cart/route.ts', ['POST'])[0]?.name).toBe('POST /cart')
    expect(routeOperations('app/route.ts', ['GET'])[0]?.name).toBe('GET /')
    expect(routeOperations('app/_lib/route.ts', ['GET'])).toEqual([])
    expect(routeOperations('pages/api/users/index.ts', ['default'])[0]?.name).toBe('ANY /api/users')
    expect(routeOperations('pages/about.tsx', ['default'])).toEqual([])
    expect(routeOperations('apps/web/lib/route.ts', ['GET'])).toEqual([])
  })
})

describe('DDL kept in code', () => {
  it('reads CREATE TABLE from string and template literals only', () => {
    const source = "// CREATE TABLE not_me (id int)\nconst a = `CREATE TABLE IF NOT EXISTS events (\n id INTEGER PRIMARY KEY, title TEXT, ${'x'} TEXT)`\nconst b = 'SELECT 1'\n"
    expect(ddlStrings('db.ts', source)).toHaveLength(1)
  })

  it('gives a Next.js app with its schema in code its tables and routes', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-next-')))
    roots.push(root)
    git(root, 'init', '-q', '-b', 'main')
    write(root, 'package.json', JSON.stringify({ name: 'web', dependencies: { next: '14' } }))
    // The reset's DROP comes after the CREATE in the file but runs before it: code DDL ignores drops.
    write(root, 'lib/db.ts', "export function init(db: any) { db.exec(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, title TEXT)`) }\nexport function all(db: any) { return db.prepare('SELECT * FROM events').all() }\nexport function reset(db: any) { db.exec('DROP TABLE IF EXISTS events') }\n")
    write(root, 'app/api/events/route.ts', "import { all } from '../../../lib/db'\nexport async function GET() { return all(null) }\nexport const dynamic = 'force-dynamic'\n")
    write(root, 'tests/db.test.ts', "const t = 'CREATE TABLE scratch (id int)'\n")
    applyPlan(planInit(root, {}))
    const structure = buildStructure(load(root)!)
    expect(structure.tables).toEqual([{ name: 'events', columns: ['id', 'title'], source: 'lib/db.ts' }])
    expect(structure.files['lib/db.ts']?.tables).toEqual(['events'])
    expect(structure.operations).toEqual([{ name: 'GET /api/events', kind: 'http', source: 'app/api/events/route.ts' }])
    expect(structure.files['app/api/events/route.ts']?.resolvers).toEqual(['GET /api/events'])
  })
})
