# Kime

Keeps a repo's knowledge on disk, and checks it against the code, so coding agents read it instead
of re-deriving it from the code every session:

- **Decision records**: why the system is the way it is, one file per decision. Each record is anchored to
  the code and tests it is about, so it fails a check when it goes stale.
- **Verify gate**: the checks a change must pass, scoped to what the branch touches, run by a
  Claude Code Stop hook before Claude calls the work done.
- **PR guard**: keeps a branch to one small, single-domain PR.
- **Agent-agnostic instructions**: one canonical `.kime/AGENTS.md`, with pointers from each
  agent's own file (Claude Code, and agents that read `AGENTS.md`).
- **Condensed rules**: `.kime/RULES.md`, short bullets that each cite their source doc or the tool
  config enforcing them, inlined into `.kime/AGENTS.md` so every agent has them in context.
- **Ontology**: the domain as people explain it (entities and their terms, lifecycles, actors,
  integrations) in `.kime/ontology/*.yaml`, anchored to the code and checked like decisions. A term
  table is inlined into `.kime/AGENTS.md`; `kime q <term>` gives the rest (code, tables, states and
  transitions with who may trigger them, decisions about the same code). Format:
  `templates/ontology/README.md`.
- **Code graph**: extracted automatically from the code (files, imports resolved through tsconfig
  paths and workspaces, exports, tables and columns from SQL, GraphQL/OpenAPI operations and the code
  that implements them, tests), cached per checkout in its git dir and rebuilt when the code changes.
  `kime impact <file | path#symbol>` (or `--changed`) lists the tests that reach a change, its
  dependents, and the operations, tables, ontology entries and decisions involved; `kime q` also
  answers table and operation names and says where an entity's code lives.
- Planned: an MCP server.

## Bootstrap the rules and seed decisions

```
kime bootstrap                 # index instruction files, docs, tool configs (and for the ontology,
                               # the code graph) into .kime/bootstrap/; --only rules,decisions,ontology
                               # then an agent follows .kime/bootstrap/BRIEF.md (Claude: kime-bootstrap skill)
kime bootstrap check           # the agent runs this until its drafts pass
kime rules accept              # you: after reviewing .kime/RULES.draft.md
kime decisions accept <n>      # you: per draft in .kime/decisions/drafts/ (or reject <n>)
kime ontology accept <id>      # you: per entry in .kime/ontology/drafts/, or --all (or reject <id>)
```

Nothing drafted is used until you accept it. Caps: `rules.maxLines` (150), `bootstrap.maxDrafts`
(15) and `bootstrap.maxEntities` (20) in `.kime/config.json`. `.kime/bootstrap/` is never committed.

## Set up a repo

```
npm i -g kime            # or `npm link` in this repo
kime init                # local (default) or --tracked; --agents claude,agents-md; --base <ref>; --dry-run
kime doctor
```

`kime init` detects the default branch and Node setup, never prompts, and is safe to re-run: it never
touches `.kime/config.json` or decision records once they exist, and refreshes only what Kime owns
(its marked sections, its hook entries, missing files).

| Visibility        | `.kime/`                                          | Claude                                          | Other agents                                   |
| ----------------- | ------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------- |
| local (default)   | main checkout, ignored via `.git/info/exclude`    | `CLAUDE.local.md` + `.claude/settings.local.json` | `AGENTS.md` if untracked (else skipped, with a note) |
| tracked           | committed                                         | `CLAUDE.md` + `.claude/settings.json`             | `AGENTS.md`                                    |

To switch, set `visibility` in `.kime/config.json` and re-run `kime init`.

## Layout in a repo

```
.kime/
  config.json              # settings (see templates/config.example.json); merged over defaults
  AGENTS.md                # canonical agent instructions (managed section)
  decisions/
    README.md TEMPLATE.md  # format (from templates/decisions/)
    confirmed/  pending/
```

In local mode only the main checkout has `.kime/`, and every worktree uses it. A tracked `.kime/` in
the checkout wins. `KIME_DIR` overrides both.

## Commands

```
kime init [--local|--tracked] [--agents claude,agents-md] [--base <ref>] [--dry-run]
kime doctor
kime verify [--changed] [--with <suite>]
kime decisions check [--changed]
kime decisions touched < files
kime hook <stop|head-move|pr-guard>
kime paths
```

## Claude Code hooks

`kime init` writes these hooks into the repo's Claude settings; `plugin/` wires the same hooks as a
Claude Code plugin instead. Each command skips silently where `kime` is not on `PATH`.

| Event                          | Hook        | Does                                                                |
| ------------------------------ | ----------- | ------------------------------------------------------------------- |
| Stop                           | `stop`      | runs `kime verify --changed`; blocks the stop on failure; then asks for a review of touched decision records |
| SessionStart, UserPromptSubmit | `head-move` | after a pull, merge or checkout, lists the records to review and the pending records that are ready to confirm |
| PreToolUse (Write/Edit)        | `pr-guard`  | denies edits past the size limit or into a second domain             |

Hooks do nothing in a repo without `.kime/`, and fail open if Kime itself breaks.
`KIME_SKIP_VERIFY=1` / `KIME_SKIP_PR_SIZE=1` turn them off for a session.

## Develop

```
npm install
npm run typecheck && npm test
npm run build && npm link   # puts `kime` on PATH
```
