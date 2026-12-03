import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { load } from '../src/config'
import { parseRecord, type RepoReader } from '../src/decisions/records'
import { diagnose } from '../src/init/doctor'
import { applyPlan, planInit } from '../src/init/init'
import { checkOntology } from '../src/ontology/check'
import { ontologyProblems, touchedOntologyLines } from '../src/ontology/command'
import { loadOntology, type Ontology, toEntity } from '../src/ontology/model'
import { answer, find, glossary, renderText, suggest } from '../src/ontology/query'

const FILES: Record<string, string> = {
  'GLOSSARY.md': '# Glossary\n\n## Appointment\n',
  'src/appointment.ts': 'export function updateAppointment() {}\nexport const MACHINE = { confirm: {}, cancel: {} }\n',
  'src/payments.ts': 'export function charge() {}\n',
}
const repo: RepoReader = { exists: (file) => file in FILES, read: (file) => FILES[file] ?? '' }

const APPOINTMENT = {
  id: 'appointment',
  name: 'Appointment',
  definition: 'A booked consultation.',
  aliases: ['booking'],
  avoid: ['session'],
  sources: ['GLOSSARY.md#Appointment'],
  anchors: ['src/appointment.ts#updateAppointment'],
  stored_in: ['appointments'],
  relations: [
    { type: 'belongs_to', target: 'patient-record' },
    { type: 'uses', target: 'payments' },
  ],
  states: [{ id: 'booked', definition: 'Held' }, { id: 'confirmed' }, { id: 'cancelled' }, { id: 'paymentInitiated' }],
  initial: ['booked'],
  transitions: [
    { id: 'confirm', from: ['booked'], to: 'confirmed', actors: ['patient', 'system'], anchors: ['src/appointment.ts#confirm'] },
    { id: 'cancel', from: ['booked', 'confirmed'], to: 'cancelled', actors: ['support-agent'], anchors: ['src/appointment.ts#cancel'] },
  ],
}

function ontology(overrides: Record<string, unknown> = {}): Ontology {
  return {
    entities: [
      toEntity({ ...APPOINTMENT, ...overrides }),
      toEntity({ id: 'patient-record', name: 'Patient record', definition: 'A patient\'s file.', anchors: ['src/appointment.ts'] }),
    ],
    actors: [
      { id: 'patient', name: 'Patient', definition: 'Receives care.', aliases: [], avoid: ['client'], sources: [], anchors: [], only: [] },
      { id: 'support-agent', name: 'Support agent', definition: 'Helps patients.', aliases: [], avoid: ['operator'], sources: [], anchors: [], only: [] },
      { id: 'system', name: 'System', definition: 'Kimevo itself.', aliases: [], avoid: [], sources: [], anchors: [], only: [] },
    ],
    integrations: [{ id: 'payments', name: 'Payments', definition: 'Takes fees.', aliases: [], avoid: [], sources: [], anchors: ['src/payments.ts#charge'], only: [] }],
    problems: [],
  }
}

describe('checkOntology', () => {
  it('accepts an ontology whose references and anchors resolve', () => {
    expect(checkOntology(ontology(), repo)).toEqual([])
  })

  it('reports broken references, anchors, sources and missing anchors', () => {
    const broken = ontology({
      sources: ['GLOSSARY.md#Booking'],
      relations: [{ type: 'owns', target: 'nobody' }],
      initial: ['pending'],
      transitions: [
        { id: 'confirm', from: ['booked'], to: 'done', actors: ['robot'], anchors: ['src/appointment.ts#approve'] },
        { id: 'cancel order', from: [], to: 'cancelled', anchors: [] },
      ],
    })
    expect(checkOntology(broken, repo)).toEqual([
      'entity appointment: source GLOSSARY.md#Booking: GLOSSARY.md has no heading or bold term "Booking"',
      'entity appointment: relation type "owns" is not one of belongs_to, has_many, part_of, uses, related_to',
      'entity appointment: relation owns nobody: no entity or integration "nobody"',
      'entity appointment status: initial state pending is not one of its states',
      "entity appointment status transition confirm: state done is not one of status's states",
      'entity appointment status transition confirm: actor robot is not in actors.yaml',
      'entity appointment status transition confirm: anchor src/appointment.ts#approve: src/appointment.ts does not declare "approve"',
      'entity appointment status transition cancel order: id must be an identifier, as the code names it',
      'entity appointment status transition cancel order: needs at least one anchor: the code that enforces it',
    ])
  })

  it('lets kinds share an id, but not two of one kind', () => {
    const shared = ontology()
    shared.actors.push({ id: 'payments', name: 'P', definition: 'x', aliases: [], avoid: [], sources: [], anchors: [], only: [] })
    expect(checkOntology(shared, repo)).toEqual([])
    shared.actors.push({ id: 'payments', name: 'Q', definition: 'y', aliases: [], avoid: [], sources: [], anchors: [], only: [] })
    expect(checkOntology(shared, repo)).toEqual(['actor payments: id used twice'])
  })
})

describe('kimevo q', () => {
  const ont = ontology()
  const record = parseRecord(
    '.kimevo/decisions/confirmed/0001-a.md',
    '---\nstatus: accepted\ntype: decision\ndecided: 2026-01-01\nanchors:\n  - src/appointment.ts#MACHINE\n---\n\n# Appointments follow the machine\n'
  )

  it('finds a node by id, name, alias, a term to avoid, or a state or transition', () => {
    expect(find(ont, 'Booking').map((match) => `${match.node.id} ${match.via}`)).toEqual(['appointment alias'])
    expect(find(ont, 'client').map((match) => `${match.node.id} ${match.via}`)).toEqual(['patient avoid'])
    expect(find(ont, 'confirmed').map((match) => `${match.node.id} ${match.via}`)).toEqual(['appointment state'])
    expect(find(ont, 'cancel').map((match) => `${match.node.id} ${match.via}`)).toEqual(['appointment transition'])
    expect(find(ont, 'nothing')).toEqual([])
    expect(suggest(ont, 'patient')).toEqual(['Patient', 'Patient record', 'patient', 'patient-record'])
  })

  it('answers what an entity is, its lifecycle, relations and the decisions about its code', () => {
    const [match] = find(ont, 'appointment')
    const text = renderText(answer(match!, ont, 'appointment', [record]))
    expect(text).toBe(
      [
        'Entity: Appointment (appointment)',
        'A booked consultation.',
        'Aliases: booking',
        'Avoid: session',
        'Sources: GLOSSARY.md#Appointment',
        'Code: src/appointment.ts#updateAppointment',
        'Tables: appointments',
        'Relations: belongs_to patient-record, uses payments (integration)',
        'Lifecycle (initial: booked):',
        '  booked: Held',
        '  confirmed',
        '  cancelled',
        '  paymentInitiated',
        '  Transitions:',
        '    confirm: booked -> confirmed  by patient, system  [src/appointment.ts#confirm]',
        '    cancel: booked|confirmed -> cancelled  by support-agent  [src/appointment.ts#cancel]',
        'Decisions about the same code:',
        '  .kimevo/decisions/confirmed/0001-a.md: Appointments follow the machine',
      ].join('\n')
    )
  })

  it('answers what an actor may trigger and who uses an integration', () => {
    const actor = answer(find(ont, 'operator')[0]!, ont, 'operator', [])
    expect(renderText(actor)).toContain('"operator" is a term to avoid here; say "Support agent".')
    expect(actor.mayTrigger).toEqual([
      { entity: 'appointment', field: 'status', transition: 'cancel', from: ['booked', 'confirmed'], to: ['cancelled'], only: [] },
    ])
    expect(answer(find(ont, 'payments')[0]!, ont, 'payments', []).usedBy).toEqual(['appointment'])
  })
})

describe('glossary', () => {
  it('is one line per node, grouped by kind', () => {
    expect(glossary(ontology()).split('\n').slice(0, 4)).toEqual([
      '### Entities',
      '',
      '- **Appointment**: A booked consultation. (also booking; not session)',
      '- **Patient record**: A patient\'s file.',
    ])
  })
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

describe('ontology files in a repo', () => {
  const roots: string[] = []
  afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

  function setUp(): string {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'kimevo-onto-')))
    roots.push(root)
    git(root, 'init', '-q', '-b', 'main')
    for (const [file, text] of Object.entries(FILES)) {
      write(root, file, text)
    }
    applyPlan(planInit(root, {}))
    write(
      root,
      '.kimevo/ontology/entities/payment.yaml',
      'id: payment\nname: Payment\ndefinition: Money taken for a booking.\nanchors: [src/payments.ts#charge]\n'
    )
    write(root, '.kimevo/ontology/actors.yaml', '- id: patient\n  name: Patient\n  definition: Receives care.\n')
    return root
  }

  it('loads, checks, and reports bad YAML and a file name that does not match the id', () => {
    const root = setUp()
    const kimevo = load(root)!
    expect(ontologyProblems(kimevo)).toEqual([])
    write(root, '.kimevo/ontology/entities/refund.yaml', 'id: refunds\nname: Refund\ndefinition: x\nanchors: [src/payments.ts]\n')
    write(root, '.kimevo/ontology/integrations.yaml', 'id: [unclosed\n')
    const problems = loadOntology(kimevo.kimevoDir).problems
    expect(problems[0]).toBe('.kimevo/ontology/entities/refund.yaml: id "refunds" must match the file name ("refund")')
    expect(problems[1]).toMatch(/^\.kimevo\/ontology\/integrations\.yaml: not valid YAML/)
  })

  it('inlines the term table into .kimevo/AGENTS.md on init, and doctor notices when it goes stale', () => {
    const root = setUp()
    applyPlan(planInit(root, {}))
    const agents = readFileSync(path.join(root, '.kimevo', 'AGENTS.md'), 'utf8')
    expect(agents).toContain('## Domain terms')
    expect(agents).toContain('- **Payment**: Money taken for a booking.')
    const instructions = (): string | undefined =>
      diagnose(load(root)!, '/usr/local/bin/kimevo').find((each) => each.message.startsWith('instructions'))?.level
    expect(instructions()).toBe('PASS')
    write(root, '.kimevo/ontology/actors.yaml', '- id: patient\n  name: Patient\n  definition: Gets care.\n')
    expect(instructions()).toBe('WARN')
  })

  it('lists the entries anchored to changed files, for the hooks', () => {
    const root = setUp()
    expect(touchedOntologyLines(load(root)!, ['src/payments.ts', 'src/other.ts'])).toEqual(['- src/payments.ts: entity Payment'])
    write(
      root,
      '.kimevo/ontology/entities/order.yaml',
      [
        'id: order',
        'name: Order',
        'definition: A purchase.',
        'anchors: [src/orders.ts#ORDER]',
        'lifecycles:',
        '  status:',
        '    states: [{ id: open, anchors: [src/rules.ts#open] }, { id: paid, anchors: [src/rules.ts#paid] }]',
        '    transitions: [{ id: pay, from: [open], to: paid, anchors: [src/rules.ts#pay] }]',
        '  archived: { states: [{ id: 0 }, { id: 1, anchors: [src/rules.ts#archived] }] }',
        '',
      ].join('\n')
    )
    expect(touchedOntologyLines(load(root)!, ['src/rules.ts'])).toEqual(['- src/rules.ts: entity Order (status open, paid; status transitions pay; archived 1)'])
  })
})

describe('the richer format', () => {
  const CODE = [
    'export enum Role { SYSTEM = "system", ADMIN = "admin" }',
    'export const MACHINE = defineMachine({ actions: { cancel: { edges: [] }, reactivate: {} } } as const)',
    'export const OTHER = { cancel: {} }',
  ].join('\n')
  const files: Record<string, string> = {
    'src/m.ts': CODE,
    'GLOSSARY.md': '# Glossary\n\n## People\n\n**Pharmacy**:\nA shop that dispenses.\n',
  }
  const code: RepoReader = { exists: (file) => file in files, read: (file) => files[file] ?? '' }
  const entity = (raw: Record<string, unknown>): Ontology => ({
    entities: [toEntity({ id: 'professional', name: 'Professional', definition: 'A doctor.', anchors: ['src/m.ts#MACHINE'], ...raw })],
    actors: [{ id: 'professional', name: 'Professional', definition: 'Acting as one.', aliases: [], avoid: [], sources: [], anchors: ['src/m.ts#Role.ADMIN'], only: ['au'] }],
    integrations: [],
    problems: [],
  })
  const LIFECYCLES = {
    lifecycles: {
      status: {
        states: [{ id: 'ACTIVE' }, { id: 'INACTIVE' }, { id: 'INVITED', only: ['au'] }],
        initial: ['INVITED'],
        transitions: [
          { id: 'reactivate', from: ['INACTIVE'], to: ['ACTIVE', 'INVITED'], actors: ['professional'], anchors: ['src/m.ts#MACHINE.actions.reactivate'], only: ['au'] },
          { id: 'invite', from: ['INVITED'], to: 'INVITED', anchors: ['src/m.ts#MACHINE.actions.cancel'] },
        ],
      },
      emailVerification: { states: [{ id: 'unverified' }, { id: 'verified' }], initial: ['unverified'], transitions: [] },
    },
  }

  it('checks several status fields, transitions to several states, variants and an actor sharing an entity id', () => {
    expect(checkOntology(entity(LIFECYCLES), code, ['de', 'au'])).toEqual([])
    expect(checkOntology(entity(LIFECYCLES), code, ['de'])).toEqual([
      'actor professional: only: au is not one of de',
      'entity professional status state INVITED: only: au is not one of de',
      'entity professional status transition reactivate: only: au is not one of de',
    ])
    expect(checkOntology(entity({ ...LIFECYCLES, states: [{ id: 'x' }] }), code, ['de', 'au'])).toContain(
      'entity professional: use either `lifecycles:` or the top-level states/initial/transitions, not both'
    )
  })

  it('resolves dotted anchors member by member, enum members included', () => {
    const broken = entity({ anchors: ['src/m.ts#OTHER.actions.cancel', 'src/m.ts#MACHINE.actions.close', 'src/m.ts#Role.NOBODY'] })
    expect(checkOntology(broken, code, ['au'])).toEqual([
      'entity professional: anchor src/m.ts#OTHER.actions.cancel: src/m.ts does not declare "OTHER.actions.cancel"',
      'entity professional: anchor src/m.ts#MACHINE.actions.close: src/m.ts does not declare "MACHINE.actions.close"',
      'entity professional: anchor src/m.ts#Role.NOBODY: src/m.ts does not declare "Role.NOBODY"',
    ])
  })

  it('cites a glossary term written in bold', () => {
    expect(checkOntology(entity({ sources: ['GLOSSARY.md#Pharmacy', 'GLOSSARY.md#pharmacy'] }), code, ['au'])).toEqual([])
  })

  it('renders each lifecycle with its field, every target state, and variant tags', () => {
    const ont = entity(LIFECYCLES)
    const matches = find(ont, 'professional')
    expect(matches.map((match) => match.kind)).toEqual(['entity', 'actor'])
    const text = renderText(answer(matches[0]!, ont, 'professional', []))
    expect(text).toContain('Lifecycle of status (initial: INVITED):')
    expect(text).toContain('  INVITED  (only au)')
    expect(text).toContain('    reactivate: INACTIVE -> ACTIVE|INVITED  by professional  (only au)  [src/m.ts#MACHINE.actions.reactivate]')
    expect(text).toContain('Lifecycle of emailVerification (initial: unverified):')
  })
})

describe('creation, per-variant transitions and variant lifecycles', () => {
  const files: Record<string, string> = { 'src/m.ts': 'export const M = { actions: { create: {}, invite: {} } }\n' }
  const code: RepoReader = { exists: (file) => file in files, read: (file) => files[file] ?? '' }
  const ontologyWith = (lifecycles: Record<string, unknown>): Ontology => ({
    entities: [toEntity({ id: 'professional', name: 'Professional', definition: 'A doctor.', anchors: ['src/m.ts#M'], lifecycles })],
    actors: ['admin', 'support-agent'].map((id) => ({ id, name: id, definition: 'x', aliases: [], avoid: [], sources: [], anchors: [], only: [] })),
    integrations: [],
    problems: [],
  })
  const STATUS = {
    status: {
      states: [{ id: 'CREATED' }, { id: 'INVITED' }, { id: 'ACTIVE' }],
      initial: ['CREATED'],
      transitions: [
        { id: 'create', from: [], to: 'CREATED', actors: ['admin'], anchors: ['src/m.ts#M.actions.create'] },
        { id: 'invite', from: ['CREATED', 'ACTIVE'], to: 'INVITED', actors: ['admin'], anchors: ['src/m.ts#M.actions.invite'], only: ['de'] },
        { id: 'invite', from: ['CREATED'], to: 'INVITED', actors: ['admin', 'support-agent'], anchors: ['src/m.ts#M.actions.invite'], only: ['au'] },
      ],
    },
    ihiStatus: { only: ['au'], states: [{ id: 'VERIFIED' }], initial: [], transitions: [] },
  }

  it('accepts a creating transition, copies of one transition for disjoint variants, and a variant lifecycle', () => {
    expect(checkOntology(ontologyWith(STATUS), code, ['de', 'au'])).toEqual([])
  })

  it('rejects copies of a transition whose variants overlap or are missing', () => {
    const overlapping = JSON.parse(JSON.stringify(STATUS)) as typeof STATUS
    overlapping.status.transitions[2]!.only = ['de', 'au']
    expect(checkOntology(ontologyWith(overlapping), code, ['de', 'au'])).toEqual([
      'entity professional status transition invite: listed twice; copies of one transition need `only:` variants that do not overlap',
    ])
    expect(checkOntology(ontologyWith({ ...STATUS, ihiStatus: { only: ['nz'], states: [] } }), code, ['de', 'au'])).toEqual([
      'entity professional ihiStatus: only: nz is not one of de, au',
    ])
  })

  it('shows creation as (new) and tags variant lifecycles and transitions', () => {
    const ont = ontologyWith(STATUS)
    const text = renderText(answer(find(ont, 'professional')[0]!, ont, 'professional', []))
    expect(text).toContain('    create: (new) -> CREATED  by admin  [src/m.ts#M.actions.create]')
    expect(text).toContain('    invite: CREATED -> INVITED  by admin, support-agent  (only au)  [src/m.ts#M.actions.invite]')
    expect(text).toContain('Lifecycle of ihiStatus  (only au):')
  })
})

describe('state aliases', () => {
  const code: RepoReader = { exists: () => true, read: () => 'export const M = {}\n' }
  const withStates = (states: unknown[]): Ontology => ({
    entities: [toEntity({ id: 'event', name: 'Event', definition: 'A meetup.', anchors: ['src/m.ts#M'], lifecycles: { state: { states, initial: [], transitions: [] } } })],
    actors: [],
    integrations: [],
    problems: [],
  })

  it('names other spellings of a state, found by kimevo q and shown with it', () => {
    const ont = withStates([{ id: 'archived', aliases: ['Archived', 'ARCHIVED'] }, { id: 'active' }])
    expect(checkOntology(ont, code)).toEqual([])
    expect(find(ont, 'ARCHIVED').map((match) => match.via)).toEqual(['state'])
    expect(renderText(answer(find(ont, 'event')[0]!, ont, 'event', []))).toContain('  archived (also Archived, ARCHIVED)')
  })

  it('refuses a spelling that names two states, in either order', () => {
    expect(checkOntology(withStates([{ id: 'archived', aliases: ['active'] }, { id: 'active' }]), code)).toEqual([
      'entity event state: active names two states; a value belongs to one state, as its id or an alias',
    ])
    expect(checkOntology(withStates([{ id: 'active' }, { id: 'archived', aliases: ['active', 'gone away'] }]), code)).toEqual([
      'entity event state: state archived alias "gone away" must be an identifier, as the code spells it',
      'entity event state: active names two states; a value belongs to one state, as its id or an alias',
    ])
  })
})

describe('any-case states and flag values', () => {
  const code: RepoReader = { exists: () => true, read: () => 'export const M = {}\n' }
  const withLifecycle = (lifecycle: Record<string, unknown>): Ontology => ({
    entities: [toEntity({ id: 'event', name: 'Event', definition: 'A meetup.', anchors: ['src/m.ts#M'], lifecycles: { state: lifecycle } })],
    actors: [],
    integrations: [],
    problems: [],
  })

  it('takes ignoreCase on a state or a lifecycle, shows it, and treats case variants as one value', () => {
    const ont = withLifecycle({ states: [{ id: 'archived', ignoreCase: true }, { id: 'active' }], initial: [], transitions: [] })
    expect(checkOntology(ont, code)).toEqual([])
    expect(renderText(answer(find(ont, 'event')[0]!, ont, 'event', []))).toContain('  archived (any case)')
    expect(checkOntology(withLifecycle({ ignoreCase: true, states: [{ id: 'active' }, { id: 'Active' }] }), code)).toEqual([
      'entity event state: Active names two states; a value belongs to one state, as its id or an alias',
    ])
    expect(checkOntology(withLifecycle({ states: [{ id: 'archived', ignoreCase: true, aliases: ['ARCHIVED'] }] }), code)).toEqual([
      'entity event state: state archived alias ARCHIVED differs only in case, which ignoreCase already covers',
    ])
  })

  it('accepts a flag field whose states are 0 and 1, or true and false', () => {
    const flag = withLifecycle({ states: [{ id: 0 }, { id: 1 }], initial: [0], transitions: [{ id: 'archive', from: [0], to: 1, anchors: ['src/m.ts#M'] }] })
    expect(checkOntology(flag, code)).toEqual([])
    expect(checkOntology(withLifecycle({ states: [{ id: true }, { id: 'not set' }] }), code)).toEqual([
      'entity event state: state id "not set" must be an identifier (or a flag\'s value), as the code names it',
    ])
  })
})
