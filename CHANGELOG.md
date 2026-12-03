# Changelog

All notable changes to Kime. Versions follow [semver](https://semver.org); while Kime is 0.x, a
minor version may break things. Changes to the format docs `kime init` writes into a repo
(`.kime/decisions/README.md`, `TEMPLATE.md`, `.kime/ontology/README.md`) are listed here, since
every `kime init` rewrites them.

## 0.1.0 (unreleased)

First release.

- `kime init` / `kime doctor`: set a repo up (local or tracked), wire the Claude Code hooks, keep
  one canonical `.kime/AGENTS.md` with pointers for each agent.
- `kime verify [--changed]`: the repo's checks, scoped to what a branch touches, plus the decision
  and ontology checks and a PR size check.
- Decision records anchored to code and tests; `kime decisions check|touched|accept|reject`.
- `kime bootstrap`: a brief for a coding agent to draft rules, decision records and an ontology
  from the repo's docs and code; `kime bootstrap check`, then `kime rules accept`,
  `kime decisions accept`, `kime ontology accept`.
- Ontology: entities, lifecycles, actors and integrations, anchored to the code; `kime q <term>`.
- Code graph: imports, exports, SQL tables (from .sql files and DDL in code), GraphQL, OpenAPI and
  Next.js routes; `kime impact <file>`.
- Claude Code plugin: Stop, SessionStart/UserPromptSubmit and PreToolUse hooks, and the
  `kime-bootstrap` skill.
