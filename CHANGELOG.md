# Changelog

All notable changes to Kimevo. Versions follow [semver](https://semver.org); while Kimevo is 0.x, a
minor version may break things. Changes to the format docs `kimevo init` writes into a repo
(`.kimevo/decisions/README.md`, `TEMPLATE.md`, `.kimevo/ontology/README.md`) are listed here, since
every `kimevo init` rewrites them.

## 0.1.0 (unreleased)

First release.

- `kimevo init` / `kimevo doctor`: set a repo up (local or tracked), wire the Claude Code hooks, keep
  one canonical `.kimevo/AGENTS.md` with pointers for each agent.
- `kimevo verify [--changed]`: the repo's checks, scoped to what a branch touches, plus the decision
  and ontology checks and a PR size check.
- Decision records anchored to code and tests; `kimevo decisions check|touched|accept|reject`.
- `kimevo bootstrap`: a brief for a coding agent to draft rules, decision records and an ontology
  from the repo's docs and code; `kimevo bootstrap check`, then `kimevo rules accept`,
  `kimevo decisions accept`, `kimevo ontology accept`.
- Ontology: entities, lifecycles, actors and integrations, anchored to the code; `kimevo q <term>`.
- Code graph: imports, exports, SQL tables (from .sql files and DDL in code), GraphQL, OpenAPI and
  Next.js routes; `kimevo impact <file>`.
- Claude Code plugin: Stop, SessionStart/UserPromptSubmit and PreToolUse hooks, and the
  `kimevo-bootstrap` skill.
