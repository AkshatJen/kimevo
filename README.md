# Kimevo

Coding agents re-learn your repo every session: they read code to work out conventions, why things
are the way they are, and what the domain words mean, and they get some of it wrong. Kimevo keeps that
knowledge on disk, short enough to sit in every agent's context, and checks it against the code so it
cannot quietly go stale.

- **Rules**: `.kimevo/RULES.md`, short bullets an agent must follow. Each cites the doc, code or tool
  config it comes from, and the check fails when that source disappears.
- **Decision records**: why the system is the way it is, one file per decision, anchored to the code
  and tests it is about.
- **Ontology**: the domain as people explain it: entities and their terms, lifecycles (states,
  transitions, who may trigger them), actors and external systems, anchored to the code.
- **Code graph**: imports, exports, SQL tables, API operations (GraphQL, OpenAPI, Next.js routes) and
  tests, extracted automatically, so `kimevo impact <file>` names the tests and records a change reaches.
- **Verify gate and hooks**: in Claude Code, a Stop hook runs the repo's checks on what the branch
  touches before Claude calls the work done, and asks it to review the records anchored to the code
  it changed.
- **One set of instructions for every agent**: a canonical `.kimevo/AGENTS.md`, pointed to from
  `CLAUDE.md` and `AGENTS.md`.

Kimevo does not write your knowledge for you. `kimevo bootstrap` has your coding agent draft it from the
repo's own docs and code, and nothing is used until you review and accept it.

## Install

```bash
npm install -g kimevo
```

Node 20 or later, and git. Kimevo reads TypeScript and JavaScript code; other languages get the
decision records, rules and ontology with a text fallback for anchors, but no code graph.

## Quick start

```bash
cd your-repo
kimevo init          # set the repo up (safe to re-run); --tracked to commit .kimevo/, --dry-run to preview
kimevo doctor        # check it is wired up
kimevo bootstrap     # gather the repo's docs, configs and code graph for an agent to condense
```

Then ask your coding agent to follow `.kimevo/bootstrap/BRIEF.md` (in Claude Code, the
`kimevo-bootstrap` skill). It drafts rules, decision records and an ontology, and runs
`kimevo bootstrap check` until they pass. It lists any docs that disagree with the code in
`.kimevo/bootstrap/CONFLICTS.md` for you to settle. Review the drafts, then:

```bash
kimevo rules accept
kimevo decisions accept <number>    # or reject <number>
kimevo ontology accept <id>         # or --all, or reject <id>
kimevo verify                       # every check, including the new records
```

## Local or tracked

`kimevo init` sets a repo up in one of two modes. Switch by setting `visibility` in
`.kimevo/config.json` and re-running `kimevo init`.

| Mode            | `.kimevo/`                                              | Claude Code                                      | Other agents                                           |
| --------------- | ----------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------ |
| local (default) | in the main checkout, ignored via `.git/info/exclude` | `CLAUDE.local.md`, `.claude/settings.local.json` | `AGENTS.md` if not tracked (else skipped, with a note) |
| tracked         | committed with the code                               | `CLAUDE.md`, `.claude/settings.json`             | `AGENTS.md`                                            |

Local mode keeps Kimevo private to your machine; tracked mode shares it with the team. In local mode
every worktree of the repo uses the main checkout's `.kimevo/`.

`kimevo init` never prompts. Once they exist, it leaves `.kimevo/config.json`, your records, rules and
ontology alone. It rewrites what Kimevo owns on every run: its marked sections in instruction files,
its hook entries, and the format docs in `.kimevo/decisions/` and `.kimevo/ontology/`.

## What it puts in a repo

```
.kimevo/
  config.json          settings, merged over the defaults (see templates/config.example.json)
  AGENTS.md            canonical agent instructions, with RULES.md and the term table inlined
  RULES.md             condensed rules, each citing its source
  decisions/
    confirmed/         records whose code is on the main branch
    pending/           records for work not merged yet
    README.md TEMPLATE.md
  ontology/
    entities/<id>.yaml actors.yaml integrations.yaml
    README.md
  bootstrap/           drafts' working folder; never committed
```

## Commands

```
kimevo init [--local|--tracked] [--agents claude,agents-md] [--base <ref>] [--dry-run]
kimevo doctor                                check the setup is present, wired and sane
kimevo verify [--changed] [--with <suite>]   the checks a change must pass
kimevo q <term> [--json] [--drafts]          what a domain term means: its code, lifecycle, decisions
kimevo impact <file|path#symbol>… | --changed [--json]
                                           tests, dependents, tables, operations and records a change reaches
kimevo graph build                           rebuild the code graph cache
kimevo bootstrap [--only rules,decisions,ontology] | check
kimevo rules check [--draft] | accept
kimevo decisions check [--changed] | touched < files | accept|reject <number>
kimevo ontology check | accept|reject <id> | --all
kimevo hook <stop|head-move|pr-guard>        Claude Code hooks (hook input on stdin)
kimevo paths                                 where Kimevo finds this repo's knowledge
```

`kimevo verify` runs the repo's own checks (the `typecheck`, `lint` and `test` scripts of each
`package.json`, plus `verify.full` in config), the decision and ontology checks, and a PR size
check. `--changed` limits the project checks to what the branch touches.

## Claude Code hooks

`kimevo init` writes these into the repo's Claude Code settings. Each skips silently when `kimevo` is not
on `PATH`, does nothing in a repo without `.kimevo/`, and lets the work go on if Kimevo itself fails.

| Event                          | Hook        | Does                                                                                                                              |
| ------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Stop                           | `stop`      | runs `kimevo verify --changed` and blocks the stop on failure; then asks Claude to review the records anchored to the code it changed |
| SessionStart, UserPromptSubmit | `head-move` | after a pull, merge or checkout, lists the records to review                                                                      |
| PreToolUse (Write, Edit)       | `pr-guard`  | stops edits that would push a branch past the size limit or into a second domain                                                  |

`KIMEVO_SKIP_VERIFY=1` and `KIMEVO_SKIP_PR_SIZE=1` turn them off for a session. Hooks run in the
environment Claude Code starts them in: if you installed Node through a version manager, make sure
`kimevo` is on the `PATH` Claude Code sees.

The same hooks and the `kimevo-bootstrap` skill also ship as a Claude Code plugin in `plugin/`, for
setups that prefer plugins over per-repo settings.

## Configuration

`.kimevo/config.json` is merged over the defaults: objects key by key, arrays replaced whole. The main
settings:

| Setting                     | Default                      | What it does                                                                          |
| --------------------------- | ---------------------------- | ------------------------------------------------------------------------------------- |
| `visibility`                | `local`                      | local or tracked, as above                                                            |
| `baseRefs` / `mainRefs`     | detected                     | what a branch is compared with; the main branch                                       |
| `verify.full`               | `[]`                         | extra checks, e.g. `{ "name": "typecheck", "command": ["npx", "tsc", "--noEmit"] }`   |
| `verify.projects`           | `{}`                         | per-project steps for `--changed`; `{files}` expands to the changed files             |
| `verify.suites`             | `{}`                         | opt-in suites for `--with`, e.g. integration tests                                    |
| `size.warn` / `size.max`    | 400 / 600                    | changed lines before a warning / a block                                              |
| `rules.maxLines`            | 150                          | cap on RULES.md                                                                       |
| `ontology.variants`         | `[]`                         | variants (tenants, regions) that `only:` may name                                     |
| `graph.sql` / `graph.tests` | detected / common test globs | where tables and tests come from                                                      |

Environment: `KIMEVO_DIR` points Kimevo at a specific `.kimevo/` folder.

## Develop

```bash
git clone https://github.com/AkshatJen/kimevo && cd kimevo
npm install
npm run typecheck && npm test
npm link            # puts your build of `kimevo` on PATH
```

## License

MIT
