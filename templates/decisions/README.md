# Decision records

Why the system is the way it is, in one short file per decision. The code says _what_ the system
does; design docs say _how_ it fits together; a decision record keeps the _why_: what was chosen,
what was rejected, and what would make us revisit it. Agents and new developers read these before
changing the code they are anchored to.

`kimevo decisions check` (also run by `kimevo verify` and the Stop hook) keeps every record tied to the
code of the checkout it runs in: a record whose anchor or evidence no longer resolves fails.

## Folders: `confirmed/` and `pending/`

- `confirmed/`: decisions that hold in the code on main. Fully checked on every branch.
- `pending/`: decisions from work not on main yet. Their front matter and supersession links are
  checked everywhere; their anchors and evidence only by `kimevo decisions check --changed` on a
  branch whose changes touch an anchored file.
- A new record goes in `pending/`. Give it at least one anchor or piece of evidence that only the
  new work adds, so it cannot look merged before it is.
- Once the work reaches main, `kimevo decisions check` lists the pending records whose anchors and
  evidence all resolve on main, and the HEAD-move hook surfaces them. Confirm each still holds, then
  move it to `confirmed/` and set `status: accepted` if it was `proposed`. Numbers are shared across
  all folders.
- `drafts/`: records an agent drafted from the docs during `kimevo bootstrap`, with `status: proposed`.
  Unreviewed, so agents do not rely on them and `kimevo verify` does not check them;
  `kimevo bootstrap check` does. `kimevo decisions accept <number>` moves one to `confirmed/` as
  accepted; `kimevo decisions reject <number>` deletes it.

## When to write or change one

- You make a choice a reviewer could reasonably have made differently, and the reason is not
  obvious from the code (an alternative was rejected, a constraint forced it, an incident caused it).
- A change touches code a record is anchored to: confirm the record still holds, or update it.
- A decision is reversed: do not edit the old record; write a new one that `supersedes` it, and set
  the old one's `status: superseded` and `superseded_by`.

Do not write one for what the code or the design docs already say plainly. Link to them.

## Format

Copy `TEMPLATE.md` to `pending/NNNN-kebab-case-title.md`, with the next free number across both folders.

```md
---
status: accepted # proposed | accepted | superseded
type: decision # decision (a choice) | invariant (must always hold) | model (how to think about X)
decided: 2026-04-27 # when it was decided, as a source shows it; unknown when none does
sources: # where the decision and its reasons are recorded: PRs, tickets, doc sections (path#Heading), code comments (path#symbol)
  - PR #123
anchors: # the code it is about: path#symbol, or a path alone for a non-code file
  - src/orders/cancel.ts#cancelOrder
evidence: # tests that fail if it stops holding: path > describe title > test title (an it.each title as written, %s and all); none (or []) if untested
  - test/orders.test.ts > cancelOrder > refunds a paid order
supersedes: none # or the number of the record this replaces
superseded_by: none
review_by: 2027-05-01 # optional: when to check it still holds
---

# Title as a statement of the decision

## Context

## Decision

## Alternatives rejected

## Consequences
```

Rules the checker enforces:

- A record lives in `confirmed/` or `pending/`, never at the top level.
- `status`, `type`, `decided` and at least one anchor are required.
- An anchor's file must exist. Its `#symbol` must be declared in it (TypeScript/JavaScript files are
  parsed: a function, variable, type, class, method or object key); in any other file it must appear
  in the text.
- Each evidence's file must exist and define a test with every title given (TS/JS: a `describe` /
  `it` / `test` call; any other file: the title appears in the text).
- An `accepted` `invariant` needs at least one piece of evidence. A `decision` or `model` may have
  none, but evidence makes it far more trustworthy.
- `supersedes` and `superseded_by` must name existing records and point at each other.

The checker proves the anchors and tests exist; the test suites prove the tests pass. What neither
can prove is that the prose is right, so state only what the sources support, cite them, and write
"Not recorded" rather than guess a reason.

## How agents use them

- Before changing anchored code, read the records anchored to it and keep to them, or tell the user
  which record the change revisits and why.
- Trust follows the evidence: an anchored record with passing evidence can be relied on; one without
  evidence is a strong hint, to be confirmed by reading the anchored code.
