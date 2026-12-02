# Kime

Keeps a repo's knowledge on disk, and checks it against the code, so coding agents read it instead
of re-deriving it from the code every session:

- **Decision records**: why the system is the way it is, one file per decision. Each record is anchored to
  the code and tests it is about, so it fails a check when it goes stale.
- **Verify gate**: the checks a change must pass, scoped to what the branch touches, run by a
  Claude Code Stop hook before Claude calls the work done.
- **PR guard**: keeps a branch to one small, single-domain PR.
- Planned: condensed rules (`RULES.md`), `kime init` / `kime bootstrap`, and a graph ontology of the
  codebase and domain, queryable from the CLI and over MCP.

## Layout in a repo

```
.kime/
  config.json              # settings (see templates/config.example.json); merged over defaults
  decisions/
    README.md TEMPLATE.md  # format (from templates/decisions/)
    confirmed/  pending/
```

`.kime/` is local and git-ignored by default; only the main checkout has it and every worktree uses it.
A tracked `.kime/` in the checkout wins. `KIME_DIR` overrides both.

## Commands

```
kime verify [--changed] [--with <suite>]
kime decisions check [--changed]
kime decisions touched < files
kime hook <stop|head-move|pr-guard>
kime paths
```

## Claude Code hooks

`plugin/` is a Claude Code plugin that wires the hooks (`kime` must be on `PATH`):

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
