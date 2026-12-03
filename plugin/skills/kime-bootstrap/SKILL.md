---
name: kime-bootstrap
description: Condense this repo's knowledge into Kime's drafts — rules (.kime/RULES.draft.md), seed decision records (.kime/decisions/drafts/) and the domain ontology (.kime/ontology/drafts/) — from its docs, tool configs and code. Use when the user says "kime bootstrap", "bootstrap the rules", or asks to set up Kime's rules or decision records for a repo that already ran `kime init`.
---

# Kime bootstrap

1. Run `kime bootstrap` (or `kime bootstrap --only <parts>` when the user names some of rules,
   decisions, ontology). It indexes the repo's instruction files, docs and tool configs into
   `.kime/bootstrap/sources.json` and writes the task in `.kime/bootstrap/BRIEF.md`. If it says
   there is no `.kime/`, tell the user to run `kime init` first and stop.
2. Read `.kime/bootstrap/BRIEF.md` and follow it exactly. It is the task; this skill only runs it.
   - Read every instruction file in full. For large docs, read the headings in `sources.json`
     first, then the sections that hold rules or reasons; use subagents to read big docs in
     parallel when that is faster, and have them return candidate rules with their citations.
   - Write only inside `.kime/`.
3. Run `kime bootstrap check`; fix what it reports until it passes.
4. Report to the user: how many rules and draft records, the sources you relied on most, what you
   left out and why, and any conflicts between sources. Then tell them how to review:
   as BRIEF.md's last section says (`kime rules accept`, `kime decisions accept <n>`,
   `kime ontology accept <id>`). Never accept drafts yourself.
