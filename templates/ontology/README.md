# Ontology

The repo's domain as a person would explain it: the things it deals with, what they are called, how
they change state and who changes them, and the external systems involved. Each entry is
anchored to the code, so `kimevo ontology check` (also run by `kimevo verify` and the hooks) fails when
the code moves away from it.

Agents get a one-line term table in `.kimevo/AGENTS.md` and query details with `kimevo q <term>`.
After editing these files, run `kimevo init` to refresh that table.

## Files

```
entities/<id>.yaml   one entity per file; the file name is its id
actors.yaml          who acts: a list
integrations.yaml    external systems: a list
```

`drafts/` mirrors this layout: entries `kimevo bootstrap` had an agent draft. Agents do not rely on
them; `kimevo ontology accept <id>` (or `--all`) checks one against this ontology and the code and
moves it in, bringing the drafted actors and integrations an entity needs; `reject <id>` deletes it.
A bare id means the entity, else the actor, else the integration; `actor:<id>` names one kind.
`kimevo q <term> --drafts` also searches the drafts, marking what it finds there.

## An entity

```yaml
id: appointment                      # kebab-case, = the file name
name: Appointment
definition: A booked consultation between a patient and a professional.
aliases: [booking]                   # other names that mean this
avoid: [session]                     # names not to use for it
sources: [GLOSSARY.md#Appointment]   # where it is described: path#heading (or a **bold** glossary term), or free text
anchors: [src/db/appointment.ts#updateAppointment]   # required: the code it lives in
only: []                             # the variants it exists in (ontology.variants in config); empty: all
stored_in: [appointments]            # tables
relations:                           # belongs_to | has_many | part_of | uses | related_to
  - { type: belongs_to, target: patient }   # another entity
  - { type: uses, target: payments }        # or an integration
states:                              # the lifecycle of its `status` field
  - { id: booked, definition: "Held, awaiting payment", anchors: [] }   # quote text with commas in { }
  - { id: confirmed, ignoreCase: true }     # any letter case counts (Confirmed, CONFIRMED)
  - { id: cancelled, aliases: [canceled] }  # other spellings the code accepts for this value
  - { id: rescheduled, only: [de] }
initial: [booked]
transitions:
  - id: book
    from: []                         # empty: the transition creates the record
    to: booked
    actors: [patient]
    anchors: [src/rules/appointment.ts#MACHINE.actions.book]
  - id: confirm
    from: [booked]
    to: confirmed                    # or a list, when the code picks the target from facts
    actors: [patient, system]        # ids from actors.yaml
    anchors: [src/rules/appointment.ts#MACHINE.actions.confirm]   # required: the code that enforces it
    definition: Payment succeeded.   # optional
    only: []                         # optional, as above
```

An entity with more than one status field describes each under `lifecycles:` instead of the
top-level `states` / `initial` / `transitions` (which mean `lifecycles.status`); not both. A
lifecycle that exists in one variant only takes `only:`; its states and transitions inherit it.
`initial: []` suits a status with no single starting value (empty until set, or each record
loaded with its own). A value that only a schema, a type or seed data defines is still a state:
anchor it where it is defined. Data the code never changes keeps its states with `transitions: []`:

A flag field's states are its values, `0` / `1` or `true` / `false`. `ignoreCase: true` on a
lifecycle applies to all its states.

```yaml
lifecycles:
  status:            { states: [...], initial: [...], transitions: [...] }
  archived:          { states: [{ id: 0 }, { id: 1 }], initial: [0], transitions: [] }
  emailVerification: { states: [{ id: unverified }, { id: verified }], initial: [unverified], transitions: [] }
  ihiStatus:         { only: [au], states: [...], initial: [], transitions: [...] }
```

When one action differs by variant (other actors, other `from` states), list it once per variant
under the same id, each copy with an `only:` that the others do not share:

```yaml
  - { id: invite, from: [CREATED, ACTIVE], to: INVITED, actors: [admin], only: [de], anchors: [...] }
  - { id: invite, from: [CREATED], to: INVITED, actors: [admin, support-agent], only: [au], anchors: [...] }
```

Anchors may be dotted: `file.ts#MACHINE.actions.confirm` must resolve member by member (through
`as const`, `satisfies` and a call such as `defineMachine({ ... })`), and `file.ts#Role.ADMIN` names
an enum member. A plain `#confirm` matches any declaration or key of that name in the file.

## Actors and integrations

```yaml
# actors.yaml
- id: patient
  name: Patient
  definition: The person receiving care.
  avoid: [client]

# integrations.yaml
- id: payments
  name: Payment provider
  definition: Takes booking fees.
  anchors: [src/payments/client.ts]
```

Leave `actors.yaml` / `integrations.yaml` out while they would be empty; the check warns on an empty one.

## What the check enforces

- Entity, actor and integration ids are kebab-case and unique within their kind: an actor may share
  an entity's id (`patient` the record and `patient` acting). Every entry has a definition.
- Status fields, states, their aliases and transitions are identifiers (a state may be a flag's
  value), and a spelling names one state, in any case under `ignoreCase`. Use the code's own names (`paymentInitiated`, `no_show`): the check cannot tell whether a
  state exists in the code; only anchors are checked against it.
- `only:` names variants declared in `ontology.variants` in config.
- Anchors (`path#symbol`) and path sources (`path#heading`) resolve, as in decision records.
- Every entity has an anchor, and so does every transition.
- Relation targets (entities or integrations, live or in the same drafts), actors, initial states
  and transition states all exist. `stored_in` names tables.
- A transition id appears once per lifecycle, or once per variant with non-overlapping `only:`.
- The term table stays within `ontology.maxGlossaryLines` (config).

State only what the code or a doc supports; leave a definition short rather than guess.
